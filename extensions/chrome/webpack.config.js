const path = require("path");
const TerserWebpackPlugin = require("terser-webpack-plugin");
const CopyWebpackPlugin = require("copy-webpack-plugin");

module.exports = {
    entry: {
        main: "./src/index.js",
        background: "./src/background/mainBackground.js",
        options: "./src/options/index.js",
    },
    output: {
        path: path.resolve(__dirname, "dist"),
        filename: "[name].bundle.js",
    },
    module: {
        rules: [
            {
                test: /\.jsx?$/,
                exclude: /node_modules/,
                use: {
                    loader: "babel-loader",
                },
            },
            {
                test: /\.css$/,
                use: ["style-loader", "css-loader"],
            },
        ],
    },
    resolve: {
        extensions: [".js", ".jsx"],
    },
    mode: "development",
    devtool: false, // Disable source maps to ensure CSP compliance
    plugins: [
        new CopyWebpackPlugin({
            patterns: [
                { from: "src/sidebar.html", to: "sidebar.html" },
                { from: "src/options.html", to: "options.html" },
                { from: "images", to: "images" },
                { from: "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs", to: "pdf.worker.mjs" },
                { from: "node_modules/tesseract.js/dist/worker.min.js", to: "tesseract/worker.min.js" },
                { from: "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js", to: "tesseract/tesseract-core-simd-lstm.wasm.js" },
                { from: "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", to: "tesseract/lang-data/eng.traineddata.gz" },
                { from: "node_modules/tesseract.js/LICENSE.md", to: "tesseract/licenses/tesseract.js-LICENSE.md" },
                { from: "node_modules/tesseract.js-core/LICENSE", to: "tesseract/licenses/tesseract.js-core-LICENSE" },
                { from: "node_modules/@tesseract.js-data/eng/README.md", to: "tesseract/licenses/eng-data-README.md" },
                {
                    from: "manifest.json",
                    to: "manifest.json",
                    transform(content) {
                        const manifest = JSON.parse(content.toString());
                        if (manifest.background?.service_worker) {
                            manifest.background.service_worker = manifest.background.service_worker.replace(/^dist\//, "");
                        }
                        if (manifest.options_ui?.page) {
                            manifest.options_ui.page = manifest.options_ui.page.replace(/^dist\//, "");
                        }
                        if (manifest.side_panel?.default_path) {
                            manifest.side_panel.default_path = manifest.side_panel.default_path.replace(/^dist\//, "");
                        }
                        (manifest.content_scripts || []).forEach((script) => {
                            script.js = (script.js || []).map((file) => file.replace(/^dist\//, ""));
                        });
                        return JSON.stringify(manifest, null, 4);
                    },
                },
            ],
        }),
    ],
    optimization: {
        minimize: true,
        minimizer: [
            new TerserWebpackPlugin({
                // A single minifier worker avoids platform-specific chunk ordering and keeps clean builds reproducible.
                parallel: false,
                terserOptions: {
                    compress: {
                        drop_console: true,
                    },
                },
            }),
        ],
    },
};
