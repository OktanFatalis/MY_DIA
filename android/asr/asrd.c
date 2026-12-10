// Постоянный процесс распознавания: модель загружается один раз, дальше строка с путём к WAV -> строка JSON.
#include <stdio.h>
#include <string.h>
#include "c-api.h"

int main(int argc, char **argv) {
  int whisper = argc > 1 && strcmp(argv[1], "whisper") == 0;
  if (argc < 5) { fprintf(stderr, "usage: asrd encoder decoder joiner tokens | asrd whisper encoder decoder tokens\n"); return 2; }
  SherpaOnnxOfflineRecognizerConfig config;
  memset(&config, 0, sizeof(config));
  config.feat_config.sample_rate = 16000;
  config.feat_config.feature_dim = 80;
  if (whisper) {
    config.model_config.whisper.encoder = argv[2];
    config.model_config.whisper.decoder = argv[3];
    config.model_config.whisper.language = argc > 5 ? argv[5] : ""; // пусто — язык определяется сам
    config.model_config.whisper.task = "transcribe";
    config.model_config.whisper.tail_paddings = -1;
    config.model_config.model_type = "whisper";
  } else {
    config.model_config.transducer.encoder = argv[1];
    config.model_config.transducer.decoder = argv[2];
    config.model_config.transducer.joiner = argv[3];
    config.model_config.model_type = "nemo_transducer";
  }
  config.model_config.tokens = argv[4];
  config.model_config.num_threads = 4;
  config.model_config.provider = "cpu";
  config.decoding_method = "greedy_search";
  const SherpaOnnxOfflineRecognizer *recognizer = SherpaOnnxCreateOfflineRecognizer(&config);
  if (!recognizer) { fprintf(stderr, "recognizer failed\n"); return 1; }
  char path[4096];
  while (fgets(path, sizeof(path), stdin)) {
    path[strcspn(path, "\r\n")] = 0;
    const SherpaOnnxWave *wave = SherpaOnnxReadWave(path);
    if (!wave) { puts("{\"error\":\"cannot read wav\"}"); fflush(stdout); continue; }
    const SherpaOnnxOfflineStream *stream = SherpaOnnxCreateOfflineStream(recognizer);
    SherpaOnnxAcceptWaveformOffline(stream, wave->sample_rate, wave->samples, wave->num_samples);
    SherpaOnnxDecodeOfflineStream(recognizer, stream);
    const char *json = SherpaOnnxGetOfflineStreamResultAsJson(stream);
    puts(json ? json : "{\"error\":\"no result\"}");
    fflush(stdout);
    if (json) SherpaOnnxDestroyOfflineStreamResultJson(json);
    SherpaOnnxDestroyOfflineStream(stream);
    SherpaOnnxFreeWave(wave);
  }
  SherpaOnnxDestroyOfflineRecognizer(recognizer);
  return 0;
}
