# Datacube Web

The web app uses JavaScript, ES modules, and Vite. Install the dependencies listed in the [root guide](../README.md). From this directory, run `npm run dev` to start Vite at http://127.0.0.1:8781 or `npm run build` to generate `dist/`. Vite serves the interface on its own. Authentication and API requests require the full Datacube installation.

Light and dark theme colors live in `src/styles/tokens.css`. See [Interface languages](I18N.md) for instructions on translating a screen. Run `npm run check` before submitting changes. The concept guard compares existing exceptions against the limits in [duplicate-limits.json](../contracts/duplicate-limits.json).
