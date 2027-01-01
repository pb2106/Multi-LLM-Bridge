import { GeminiAdapter } from '../adapters/gemini/adapter.js';
import { registerContentBridge } from './bridge.js';

registerContentBridge(new GeminiAdapter());
