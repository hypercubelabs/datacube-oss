#!/usr/bin/env node
// Developer Launcher: runs source code without build. The distributed package uses dist/bin.js.
import './register-dev.mjs';
await import('../src/bin.ts');
