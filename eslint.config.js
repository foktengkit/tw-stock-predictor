// 程式碼檢查（npm run lint）：ESLint 建議規則
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/', 'data/', 'dist/'] },
  js.configs.recommended,
  {
    // 伺服器、腳本、測試：Node.js（CommonJS）
    files: ['**/*.js'],
    ignores: ['public/js/**'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  {
    // 瀏覽器端：ES module
    files: ['public/js/**/*.js'],
    languageOptions: { sourceType: 'module', globals: globals.browser },
  },
  {
    // 前後端共用的技術指標（UMD）：瀏覽器用一般 <script> 載入，Node.js 用 module.exports
    files: ['public/js/indicators.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, module: 'readonly' } },
  },
];
