import { ensureBrowser } from "@remotion/renderer";

// Downloads Remotion's headless Chromium once, so the first render doesn't have to.
await ensureBrowser();
console.log("Remotion browser ready.");
