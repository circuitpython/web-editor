// Loopback-only development server for the AI feature prototype.
import { defineConfig } from "vite";
import { createAiIntegrationMiddleware } from "./tools/ai-integration/dev-endpoint.js";

const target = new URL(process.env.CIRCUITPY_BOARD_URL || "http://circuitpython.local");
if (target.protocol !== "http:" || target.username || target.password || target.pathname !== "/") {
    throw new Error("CIRCUITPY_BOARD_URL must be an HTTP board origin without credentials or a path.");
}

function boardProxy({websocket = false} = {}) {
    return {
        target: target.origin,
        changeOrigin: true,
        ws: websocket,
        configure(proxy) {
            const setBoardOrigin = request => request.setHeader("Origin", target.origin);
            proxy.on("proxyReq", setBoardOrigin);
            proxy.on("proxyReqWs", setBoardOrigin);
            // A board file opened as a page must not gain the editor's
            // origin and access the locally saved provider credentials.
            proxy.on("proxyRes", response => {
                response.headers["content-security-policy"] = "sandbox";
            });
        },
    };
}

const editorRoute = {
    name: "prototype-editor-route",
    configureServer(server) {
        server.middlewares.use((request, _response, next) => {
            // Serve the actual editor at the board-style path instead of the
            // bootstrap which otherwise fetches assets from localhost:5173.
            const url = new URL(request.url, "http://localhost");
            if (url.pathname === "/code/") request.url = `/index.html${url.search}`;
            next();
        });
    },
};

const aiIntegration = {
    name: "local-ai-integration",
    configureServer(server) {
        if (server.config.server.host !== "127.0.0.1") {
            throw new Error("The AI development server must bind to 127.0.0.1.");
        }
        server.middlewares.use(createAiIntegrationMiddleware({browserKeys: server.config.mode === "ai-browser"}));
    },
};

export default defineConfig({
    plugins: [editorRoute, aiIntegration],
    server: {
        host: "127.0.0.1",
        port: 5174,
        strictPort: true,
        allowedHosts: ["localhost"],
        proxy: {
            "/fs/": boardProxy(),
            "/cp/": boardProxy({websocket: true}),
        },
    },
});
