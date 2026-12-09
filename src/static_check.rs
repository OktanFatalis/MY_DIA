//! Проверка интерфейса: скрипты страницы делят одно глобальное пространство имён,
//! и одно имя, объявленное в двух файлах, обрывает загрузку всего приложения.
#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    #[test]
    fn page_scripts_do_not_redeclare_globals() {
        let html = std::fs::read_to_string("static/index.html").unwrap();
        let mut seen: HashMap<String, String> = HashMap::new();
        let mut clashes = Vec::new();
        for part in html.split("<script src=\"/").skip(1) {
            let file = part.split('"').next().unwrap();
            let src = std::fs::read_to_string(format!("static/{file}")).unwrap();
            for line in src.lines() {
                let rest = ["const ", "let ", "var ", "function ", "async function ", "class "].iter().find_map(|k| line.strip_prefix(k));
                let Some(rest) = rest else { continue };
                let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$').collect();
                if name.is_empty() { continue; }
                if let Some(first) = seen.insert(name.clone(), file.to_string()) { clashes.push(format!("{name}: {first} и {file}")); }
            }
        }
        assert!(clashes.is_empty(), "одно имя объявлено дважды: {clashes:?}");
    }
}
