/// <reference types="vite/client" />
import type { YanzuboxApi } from '../../preload';

declare global {
  interface Window {
    yanzubox: YanzuboxApi;
  }
}

export {};
