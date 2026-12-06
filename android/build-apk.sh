#!/usr/bin/env bash
# Собирает android/build/MY_DIA.apk для Poco F6 (arm64). Gradle не нужен.
#   ./build-apk.sh              — полная сборка: нода + llama.cpp + APK
#   ./build-apk.sh --shell-only — только оболочка без программ внутри (проверка сборки APK)
#   ./build-apk.sh --install    — после сборки поставить на телефон по USB
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK_VERSION=28.2.13676358
# Набор инструкций под Snapdragon 8s Gen 3. Для старых телефонов (Poco F3): ARM_ARCH=armv8.2-a+dotprod+fp16
ARM_ARCH="${ARM_ARCH:-armv8.2-a+dotprod+i8mm+fp16}"
NDK="$SDK/ndk/$NDK_VERSION"
TOOLS="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-34/android.jar"
OUT="$HERE/build"
STAGE="$OUT/stage"
rm -rf "$STAGE" "$OUT/classes" "$OUT/assets" "$OUT/dex"
mkdir -p "$STAGE/lib/arm64-v8a" "$OUT/classes" "$OUT/assets/node" "$OUT/dex"

if [[ " $* " != *" --shell-only "* ]]; then
  if [ ! -d "$NDK" ]; then
    echo "== Нужен Android NDK $NDK_VERSION (sdkmanager спросит про лицензию)"
    "$SDK/cmdline-tools/latest/bin/sdkmanager" "ndk;$NDK_VERSION"
  fi
  BIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
  echo "== Нода (Rust)"
  rustup target add aarch64-linux-android
  ( cd "$ROOT" && env CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$BIN/aarch64-linux-android29-clang" \
      CC_aarch64_linux_android="$BIN/aarch64-linux-android29-clang" AR_aarch64_linux_android="$BIN/llvm-ar" \
      cargo build --release --target aarch64-linux-android )
  cp "$ROOT/target/aarch64-linux-android/release/MY_DIA" "$STAGE/lib/arm64-v8a/libmydia.so"
  echo "== llama.cpp v1.1.1"
  [ -d "$OUT/llama.cpp" ] || git clone --depth 1 --branch v1.1.1 https://github.com/ggml-org/llama.cpp "$OUT/llama.cpp"
  cmake -S "$OUT/llama.cpp" -B "$OUT/llama-build" -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-29 -DANDROID_STL=c++_static -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF -DGGML_OPENMP=OFF -DGGML_NATIVE=OFF -DGGML_CPU_ARM_ARCH="$ARM_ARCH" \
    -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF
  cmake --build "$OUT/llama-build" -j "$(nproc)" --target llama-server
  cp "$OUT/llama-build/bin/llama-server" "$STAGE/lib/arm64-v8a/libllama-server.so"
  "$BIN/llvm-strip" "$STAGE"/lib/arm64-v8a/*.so
fi

echo "== Распознавание речи (sherpa-onnx; сами модели скачиваются в приложении)"
CACHE="$HERE/cache"
mkdir -p "$CACHE"
fetch() { # адрес файл sha256
  [ -f "$CACHE/$2" ] || { curl -fL -sS --retry 20 -o "$CACHE/$2.part" "$1" && mv "$CACHE/$2.part" "$CACHE/$2"; }
  echo "$3  $CACHE/$2" | sha256sum -c --quiet || { echo "Не совпала контрольная сумма $2"; rm -f "$CACHE/$2"; exit 1; }
}
GH=https://github.com/k2-fsa/sherpa-onnx/releases/download
fetch "$GH/v2.0.3/sherpa-onnx-v2.0.3-android-aarch64-termux-shared.tar.bz2" sherpa.tar.bz2 f3175bb258db62badcaa0d7b6a3da4bd898bc80d567944511ca30c0f08aee4fb
rm -rf "$OUT/speech" "$OUT/assets/asr" && mkdir -p "$OUT/speech/bin"
tar xjf "$CACHE/sherpa.tar.bz2" -C "$OUT/speech/bin" --strip-components=1
# sherpa-onnx собран под Termux: нужна именно его C++-библиотека (из NDK она старее).
fetch https://packages.termux.dev/apt/termux-main/pool/main/libc/libc++/libc++_30_aarch64.deb libcxx.deb 53d0b84a7ba7459024257cb94d5b136fe13ef858567f65a8064b35950799f2ca
dpkg-deb -x "$CACHE/libcxx.deb" "$OUT/speech/cxx"
if [[ " $* " != *" --shell-only "* ]]; then
  cp "$OUT/speech/bin/bin/sherpa-onnx-offline" "$STAGE/lib/arm64-v8a/libasr.so"
  cp "$OUT/speech/bin/lib/libonnxruntime.so" "$STAGE/lib/arm64-v8a/"
  cp "$OUT/speech/cxx/data/data/com.termux/files/usr/lib/libc++_shared.so" "$STAGE/lib/arm64-v8a/"
  # Свой небольшой сервер распознавания: держит модель в памяти ради живого текста.
  cp "$OUT/speech/bin/lib/libsherpa-onnx-c-api.so" "$STAGE/lib/arm64-v8a/"
  fetch https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.3/sherpa-onnx/c-api/c-api.h c-api.h 1f738de63a206328253ff471edda96b011fa1bd6f2a028f82967a7761abc2edd
  "$BIN/aarch64-linux-android29-clang" -O2 -I "$CACHE" "$HERE/asr/asrd.c" -o "$STAGE/lib/arm64-v8a/libasrd.so" \
    -L "$STAGE/lib/arm64-v8a" -lsherpa-onnx-c-api -Wl,--allow-shlib-undefined
fi

echo "== APK"
cp -r "$ROOT/static" "$OUT/assets/node/static"
cp "$HERE/config.toml" "$OUT/assets/node/config.toml"
"$TOOLS/aapt2" compile --dir "$HERE/res" -o "$OUT/res.zip"
"$TOOLS/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest "$HERE/AndroidManifest.xml" -A "$OUT/assets" \
  --min-sdk-version 29 --target-sdk-version 34 "$OUT/res.zip"
javac -nowarn --release 11 -classpath "$JAR" -d "$OUT/classes" "$HERE"/java/ru/mydia/app/*.java
"$TOOLS/d8" --release --min-api 29 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
( cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes.dex )
if compgen -G "$STAGE/lib/arm64-v8a/*.so" >/dev/null; then ( cd "$STAGE" && zip -qr "$OUT/unsigned.apk" lib ); fi
"$TOOLS/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
# Ключ подписи создаётся один раз. Сохраните его: без него обновление поверх не установится.
KEY="$HERE/signing.keystore"
[ -f "$KEY" ] || keytool -genkeypair -keystore "$KEY" -storepass mydia-local -keypass mydia-local -alias mydia \
  -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=MY_DIA"
"$TOOLS/apksigner" sign --ks "$KEY" --ks-pass pass:mydia-local --out "$OUT/MY_DIA.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/MY_DIA.apk"
ls -lh "$OUT/MY_DIA.apk"
if [[ " $* " == *" --install "* ]]; then "$SDK/platform-tools/adb" install -r "$OUT/MY_DIA.apk"; fi
