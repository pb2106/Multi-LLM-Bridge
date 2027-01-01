import { GrokAdapter } from '../adapters/grok/adapter.js';
import { registerContentBridge } from './bridge.js';

registerContentBridge(new GrokAdapter());
