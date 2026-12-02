// Builds the app's two native addons into build/Release: the core's NDI addon (needs the NDI SDK headers in
// NDI_SDK_DIR, default ~/.cache/ndi-sdk) and the virtual webcam's V4L2 writer (native/v4l2).
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('@neriftafu/app-core/build');

const root = path.join(__dirname, '..');
process.env.NDI_SDK_DIR ||= path.join(os.homedir(), '.cache', 'ndi-sdk');
core.buildNdi(root);

const src = path.join(root, 'native', 'v4l2');
const gyp = require.resolve('node-gyp/bin/node-gyp.js', { paths: [root] });
execFileSync(process.execPath, [gyp, 'rebuild', `--directory=${src}`], { stdio: 'inherit', cwd: src, env: { ...process.env, NODE_PATH: path.join(root, 'node_modules') } });
fs.copyFileSync(path.join(src, 'build', 'Release', 'ndi_tools_v4l2.node'), path.join(root, 'build', 'Release', 'ndi_tools_v4l2.node'));
console.log('native addons in build/Release');
