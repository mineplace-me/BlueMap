/* eslint-env browser */
// Classic script so the production UMD bundle can be tested directly over file://.
window.runMapTest = async (description, test) => {
  const status = document.querySelector("#status");
  const check = (value, message) => { if (!value) throw new Error(message); };
  const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
  const data = {
    "lang/settings.conf": { default: "en", languages: [{ locale: "en", name: "English" }] },
    "lang/en.conf": {},
    "settings.json": {
      maps: ["world"], hiresSliderMin: 0, lowresSliderMin: 0,
      hiresSliderDefault: 0, lowresSliderDefault: 0
    },
    "maps/world/settings.json": {
      lowres: { lodCount: 1 }, flatView: true, perspectiveView: true, freeFlightView: true
    },
    "maps/world/textures.json": [],
    "maps/world/live/players.json": { players: [] },
    "maps/world/live/markers.json": {}
  };

  // PRBM v1 with three positions, optional 16/32-bit indices and one indexed group.
  function triangle(indexBytes = 0) {
    const groups = 56 + Math.ceil(3 * indexBytes / 4) * 4;
    const bytes = new Uint8Array(groups + (indexBytes ? 16 : 4));
    bytes.set([1, indexBytes === 4 ? 0xc1 : indexBytes ? 0x81 : 1, 3, 0, 0, indexBytes ? 3 : 0]);
    bytes.set(new TextEncoder().encode("position"), 8);
    bytes[17] = 0x21;
    const view = new DataView(bytes.buffer);
    view.setFloat32(32, 1, true);
    view.setFloat32(48, 1, true);
    if (indexBytes) {
      bytes[56 + indexBytes] = 1;
      bytes[56 + indexBytes * 2] = 2;
      view.setInt32(groups, 7, true); // material
      view.setInt32(groups + 8, 3, true); // count
    }
    view.setInt32(bytes.length - 4, -1, true); // end of groups
    return bytes;
  }

  // Keep marker visibility and preferences independent of the browser profile.
  const preferences = new Map();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: key => preferences.get(key) ?? null,
      setItem(key, value) { preferences.set(key, String(value)); }
    }
  });

  const base = new URL("./", location.href).href;
  const unexpected = [];
  window.fetch = async request => {
    const url = new URL(request.url ?? request, location.href).href;
    const path = url.startsWith(base) ? url.slice(base.length) : url;
    if (!Object.hasOwn(data, path)) {
      unexpected.push(path);
      throw new Error("Unexpected request " + path);
    }
    const value = data[path];
    return typeof value === "function" ? value(request) : new Response(JSON.stringify(value));
  };

  const inSuite = window.parent !== window && location.search === "?suite";
  let failure;
  const recordError = event => {
    failure ??= event.error ?? new Error(event.reason?.message ?? event.reason ?? event.message);
  };
  window.addEventListener("error", recordError);
  window.addEventListener("unhandledrejection", recordError);
  try {
    try {
      await test({ map: window.Bluemap, root: document.querySelector("#map-container"), data, check, tick, triangle });
    } finally {
      window.Bluemap?.dispose();
    }
    // Let pending rejections and cleanup callbacks reach the browser.
    await new Promise(resolve => setTimeout(resolve, 0));
    check(!unexpected.length, "Unexpected requests " + unexpected.join(", "));
  } catch (error) {
    failure ??= error instanceof Error ? error : new Error(String(error));
  } finally {
    window.removeEventListener("error", recordError);
    window.removeEventListener("unhandledrejection", recordError);
  }

  status.textContent = failure ? "FAIL — " + (failure.message ?? failure) : "PASS — " + description;
  if (inSuite) {
    window.parent.postMessage({ type: "bluemap-test-result", result: status.textContent }, "*");
  } else if (failure) {
    throw failure;
  }
};
