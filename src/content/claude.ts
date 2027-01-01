import { ClaudeAdapter } from '../adapters/claude/adapter.js';
import { registerContentBridge } from './bridge.js';

registerContentBridge(new ClaudeAdapter());
