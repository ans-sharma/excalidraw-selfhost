import { serializeSvg } from "../scene/export";

// PDF pages are capped at 200in (14400pt). Keep a margin below that.
const MAX_PAGE_PX = 14000 * (96 / 72);

/**
 * Prints an exported SVG through the browser's print dialog, sized so the
 * drawing fills exactly one page. Choosing "Save as PDF" there gives a vector
 * PDF with selectable text, embedded fonts and no extra dependencies.
 */
export const printSvgAsPdf = async (svg: SVGSVGElement, name: string) => {
  let width = parseFloat(svg.getAttribute("width") || "0");
  let height = parseFloat(svg.getAttribute("height") || "0");
  if (!width || !height) {
    throw new Error("Could not determine the drawing size");
  }
  const shrink = Math.min(1, MAX_PAGE_PX / Math.max(width, height));
  width = Math.floor(width * shrink);
  height = Math.floor(height * shrink);

  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  Object.assign(iframe.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "0",
    height: "0",
    border: "0",
    visibility: "hidden",
  });
  document.body.appendChild(iframe);

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  if (!win || !doc) {
    iframe.remove();
    throw new Error("Could not open the print dialog");
  }

  const title = name.replace(/[<>&"]/g, "");
  doc.open();
  doc.write(`<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  @page { size: ${width}px ${height}px; margin: 0; }
  html, body { margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  svg { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>${serializeSvg(svg)}</body>
</html>`);
  doc.close();

  // the SVG embeds its fonts and images as data URLs; let them load first
  await new Promise<void>((resolve) => {
    if (doc.readyState === "complete") {
      resolve();
    } else {
      win.addEventListener("load", () => resolve(), { once: true });
    }
  });
  await doc.fonts?.ready;

  // browsers name the PDF after the page title
  const originalTitle = document.title;
  document.title = title;
  const cleanup = () => {
    document.title = originalTitle;
    iframe.remove();
  };
  win.addEventListener("afterprint", () => setTimeout(cleanup, 0), {
    once: true,
  });
  win.focus();
  win.print();
  // print() blocks in most browsers; clean up anyway if afterprint never fires
  setTimeout(() => {
    if (iframe.isConnected) {
      cleanup();
    }
  }, 10 * 60_000);
};
