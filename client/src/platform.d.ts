export {};

declare global {
  interface Window {
    __JNK_CONFIG__?: {
      googleConfigured: boolean;
      passcodeConfigured: boolean;
    };
  }
}
