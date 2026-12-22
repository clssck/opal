import { inlineFonts } from "./inlineFonts" with { type: "macro" };

// A community plugin has no HTTP asset root. Only the desktop bundle uses these bytes.
export const fontUrls = inlineFonts();
