//! Защищённый канал между нодами: TLS 1.3 с гибридным обменом ключами X25519 + ML-KEM-768 (постквантовым).
//! Сертификат у каждой ноды свой; его отпечаток передаётся в QR при сопряжении, и второй стороне доверяют только ему.
use crate::util::{write_atomic, ApiResult};
use rustls::{client::danger::{HandshakeSignatureValid, ServerCertVerifier}, crypto::{aws_lc_rs, CryptoProvider}, pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime}, ClientConfig, DigitallySignedStruct, Error, ServerConfig, SignatureScheme};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, path::Path, sync::{Arc, RwLock}};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

/// Отпечатки сертификатов нод роя, которым доверяет эта нода. Пусто — никому.
#[derive(Default, Clone)]
pub struct Pin(Arc<RwLock<HashSet<String>>>);

impl Pin {
    #[cfg(test)]
    pub fn set(&self, fingerprint: &str) { self.set_all([fingerprint.to_string()]); }
    pub fn set_all(&self, fingerprints: impl IntoIterator<Item = String>) {
        *self.0.write().unwrap_or_else(|e| e.into_inner()) = fingerprints.into_iter().filter(|f| f.len() == 64).map(|f| f.to_ascii_lowercase()).collect();
    }
    fn has(&self, fingerprint: &str) -> bool { self.0.read().unwrap_or_else(|e| e.into_inner()).contains(fingerprint) }
}

pub fn fingerprint(der: &[u8]) -> String { Sha256::digest(der).iter().map(|b| format!("{b:02x}")).collect() }

fn provider() -> Arc<CryptoProvider> { Arc::new(aws_lc_rs::default_provider()) }

/// Своя пара «сертификат + ключ»: создаётся при первом открытии доступа и лежит рядом с токенами.
pub fn identity(data: &Path) -> ApiResult<(CertificateDer<'static>, PrivateKeyDer<'static>)> {
    let (cert_path, key_path) = (data.join("sync-cert.der"), data.join("sync-key.der"));
    if let (Ok(cert), Ok(key)) = (std::fs::read(&cert_path), std::fs::read(&key_path)) {
        return Ok((CertificateDer::from(cert), PrivatePkcs8KeyDer::from(key).into()));
    }
    let made = rcgen::generate_simple_self_signed(vec!["mydia.local".to_string()]).map_err(|e| crate::util::bad(e.to_string()))?;
    write_atomic(&cert_path, made.cert.der())?;
    write_atomic(&key_path, &made.key_pair.serialize_der())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600))?;
    }
    Ok((CertificateDer::from(made.cert.der().to_vec()), PrivatePkcs8KeyDer::from(made.key_pair.serialize_der()).into()))
}

pub fn own_fingerprint(data: &Path) -> ApiResult<String> { Ok(fingerprint(identity(data)?.0.as_ref())) }

/// Сервер принимает только гибридный постквантовый обмен и TLS 1.3: понизить защиту нельзя.
fn server_config(data: &Path) -> ApiResult<ServerConfig> {
    let mut p = aws_lc_rs::default_provider();
    p.kx_groups = vec![aws_lc_rs::kx_group::X25519MLKEM768];
    let (cert, key) = identity(data)?;
    ServerConfig::builder_with_provider(Arc::new(p)).with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|e| crate::util::bad(e.to_string()))?.with_no_client_auth().with_single_cert(vec![cert], key)
        .map_err(|e| crate::util::bad(e.to_string()))
}

/// Обычные сайты (например, API Claude) проверяются по общим корням; сопряжённая нода — по отпечатку.
#[derive(Debug)]
struct Verifier { pin: Pin, roots: Arc<rustls::client::WebPkiServerVerifier>, provider: Arc<CryptoProvider> }

impl std::fmt::Debug for Pin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("Pin") }
}

impl ServerCertVerifier for Verifier {
    fn verify_server_cert(&self, end: &CertificateDer<'_>, middle: &[CertificateDer<'_>], name: &ServerName<'_>, ocsp: &[u8], now: UnixTime) -> Result<rustls::client::danger::ServerCertVerified, Error> {
        if middle.is_empty() && self.pin.has(&fingerprint(end.as_ref())) { return Ok(rustls::client::danger::ServerCertVerified::assertion()); }
        self.roots.verify_server_cert(end, middle, name, ocsp, now)
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, s: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls12_signature(m, c, s, &self.provider.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, s: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls13_signature(m, c, s, &self.provider.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.provider.signature_verification_algorithms.supported_schemes() }
}

/// Настройки клиента для всех исходящих запросов: гибридный обмен ключами предпочитается везде, где его знают.
pub fn client_config(pin: &Pin) -> ClientConfig {
    let provider = provider();
    let store = Arc::new(rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() });
    let roots = rustls::client::WebPkiServerVerifier::builder_with_provider(store, provider.clone()).build().expect("корневые сертификаты");
    ClientConfig::builder_with_provider(provider.clone()).with_safe_default_protocol_versions().expect("протоколы TLS")
        .dangerous().with_custom_certificate_verifier(Arc::new(Verifier { pin: pin.clone(), roots, provider })).with_no_client_auth()
}

/// Для первого знакомства с нодой: сертификат принимается любой, а своя ли это нода, проверяется
/// доказательством знания ключа роя, привязанным к отпечатку сертификата (см. swarm::hello). Секретов по нему не шлют.
#[derive(Debug)]
struct AnyCert(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCert {
    fn verify_server_cert(&self, _: &CertificateDer<'_>, _: &[CertificateDer<'_>], _: &ServerName<'_>, _: &[u8], _: UnixTime) -> Result<rustls::client::danger::ServerCertVerified, Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(&self, m: &[u8], c: &CertificateDer<'_>, s: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls12_signature(m, c, s, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(&self, m: &[u8], c: &CertificateDer<'_>, s: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, Error> {
        rustls::crypto::verify_tls13_signature(m, c, s, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.0.signature_verification_algorithms.supported_schemes() }
}

pub fn probe_config() -> ClientConfig {
    let provider = provider();
    ClientConfig::builder_with_provider(provider.clone()).with_protocol_versions(&[&rustls::version::TLS13]).expect("протоколы TLS")
        .dangerous().with_custom_certificate_verifier(Arc::new(AnyCert(provider))).with_no_client_auth()
}

/// Принимает TLS-рукопожатия в отдельных задачах: медленный клиент не задерживает остальных.
pub struct Listener { ready: tokio::sync::mpsc::Receiver<(tokio_rustls::server::TlsStream<tokio::net::TcpStream>, std::net::SocketAddr)>, local: std::net::SocketAddr }

impl Listener {
    pub fn new(tcp: TcpListener, data: &Path) -> ApiResult<Self> {
        let acceptor = TlsAcceptor::from(Arc::new(server_config(data)?));
        let local = tcp.local_addr()?;
        let (send, ready) = tokio::sync::mpsc::channel(64);
        tokio::spawn(async move {
            // Сервер порта остановлен (выход из роя) — закрываем порт, иначе новый не откроется.
            loop {
                let accepted = tokio::select! { _ = send.closed() => break, r = tcp.accept() => r };
                let Ok((stream, from)) = accepted else { continue };
                let (acceptor, send) = (acceptor.clone(), send.clone());
                tokio::spawn(async move {
                    match tokio::time::timeout(std::time::Duration::from_secs(10), acceptor.accept(stream)).await {
                        Ok(Ok(tls)) => { let _ = send.send((tls, from)).await; }
                        Ok(Err(e)) => crate::log::changed("tls", &from.ip().to_string(), &format!("рукопожатие с {from} не удалось: {e}")),
                        Err(_) => crate::log::changed("tls", &from.ip().to_string(), &format!("рукопожатие с {from}: таймаут")),
                    }
                });
            }
            crate::log!("tls", "порт роя {local} закрыт");
        });
        Ok(Listener { ready, local })
    }
}

impl axum::serve::Listener for Listener {
    type Io = tokio_rustls::server::TlsStream<tokio::net::TcpStream>;
    type Addr = std::net::SocketAddr;
    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        // Отправитель живёт, пока жива сама задача приёма.
        self.ready.recv().await.expect("приём соединений остановлен")
    }
    fn local_addr(&self) -> std::io::Result<Self::Addr> { Ok(self.local) }
}

/// Какой обмен ключами был согласован — для проверки в тесте.
#[cfg(test)]
pub fn group_name(conn: &rustls::ClientConnection) -> String {
    conn.negotiated_key_exchange_group().map(|g| format!("{:?}", g.name())).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn nodes_talk_over_post_quantum_tls_and_trust_only_the_pinned_certificate() {
        let data = std::env::temp_dir().join(format!("mydia-tls-{}", crate::util::random_hex(6)));
        std::fs::create_dir_all(&data).unwrap();
        let fp = own_fingerprint(&data).unwrap();
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = tcp.local_addr().unwrap().port();
        let mut listener = Listener::new(tcp, &data).unwrap();
        tokio::spawn(async move {
            loop {
                let (mut io, _) = axum::serve::Listener::accept(&mut listener).await;
                let mut buf = [0u8; 4];
                if io.read_exact(&mut buf).await.is_ok() { let _ = io.write_all(b"pong").await; let _ = io.shutdown().await; }
            }
        });
        let connect = |pin: &str| {
            let p = Pin::default();
            p.set(pin);
            let config = Arc::new(client_config(&p));
            async move {
                let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await?;
                let tls = tokio_rustls::TlsConnector::from(config).connect(ServerName::try_from("mydia.local").unwrap(), tcp).await?;
                let mut tls = tls;
                tls.write_all(b"ping").await?;
                let mut out = Vec::new();
                tls.read_to_end(&mut out).await?;
                Ok::<_, std::io::Error>((String::from_utf8_lossy(&out).to_string(), group_name(tls.get_ref().1)))
            }
        };
        let (reply, group) = connect(&fp).await.unwrap();
        assert_eq!(reply, "pong");
        assert!(group.contains("MLKEM768"), "обмен ключами: {group}");
        // Чужой или пустой отпечаток — отказ.
        assert!(connect(&"0".repeat(64)).await.is_err());
        assert!(connect("").await.is_err());
        std::fs::remove_dir_all(data).unwrap();
    }

    #[tokio::test]
    async fn port_is_released_when_listener_is_dropped() {
        let data = std::env::temp_dir().join(format!("mydia-tls-{}", crate::util::random_hex(6)));
        std::fs::create_dir_all(&data).unwrap();
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        drop(Listener::new(tcp, &data).unwrap());
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(TcpListener::bind(addr).await.is_ok(), "порт роя остался занят после выхода из роя");
        std::fs::remove_dir_all(data).unwrap();
    }
}
