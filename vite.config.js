// vite.config.js | https://vitejs.dev/config/
import { defineConfig } from 'vite'
import mkcert from 'vite-plugin-mkcert'

const cloudflarePages = process.env.CF_PAGES === '1';
const hostedBetaAi = cloudflarePages && process.env.CF_PAGES_BRANCH === 'beta';
const betaScriptPolicy = "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'self'";

const pagesOutput = {
    name: 'cloudflare-pages-output',
    apply: 'build',
    transformIndexHtml: {
        order: 'pre',
        handler() {
            if (!hostedBetaAi) return [];
            // The editor checks this marker to require the policy even if a
            // stale app shell and a newer JavaScript bundle are mixed.
            return [{
                tag: 'meta',
                attrs: {
                    id: 'hosted-beta-ai-policy',
                    'http-equiv': 'Content-Security-Policy',
                    content: betaScriptPolicy,
                },
                injectTo: 'head-prepend',
            }];
        },
    },
    generateBundle() {
        this.emitFile({
            type: 'asset',
            fileName: '_routes.json',
            source: JSON.stringify({version: 1, include: ['/ai-integration', '/ai-integration/models'], exclude: []}),
        });
        if (hostedBetaAi) {
            this.emitFile({
                type: 'asset',
                fileName: '_headers',
                source: `/*\n  Content-Security-Policy: ${betaScriptPolicy}; frame-ancestors 'none'\n`,
            });
        }
    },
};

export default defineConfig({
    define: {
        'import.meta.env.HOSTED_BETA_AI': JSON.stringify(hostedBetaAi),
    },
    build: {
        assetsInlineLimit: 0,
        chunkSizeWarningLimit: 1500,
        rollupOptions: {
            output: {
                entryFileNames: `assets/js/[name].js`,
                chunkFileNames: `assets/js/[name].js`,
                assetFileNames: assetInfo => {
                    if (/(\.png)|(\.gif)|(\.webp)|(\.ico)$/.test(assetInfo.name)) {
                      return 'assets/images/[name].[ext]'
                    }
                    if (/(\.ttf)|(\.woff2)$/.test(assetInfo.name)) {
                      return 'assets/fonts/[name].[ext]'
                    }
                    return 'assets/[name].[ext]'
                  }
            }
        }
    },
    plugins: [mkcert(), ...(cloudflarePages ? [pagesOutput] : [])]
})
