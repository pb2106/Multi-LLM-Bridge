import { ChatGPTAdapter } from '../adapters/chatgpt/adapter.js';
import { registerContentBridge } from './bridge.js';

registerContentBridge(new ChatGPTAdapter());
