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

  try {
    await test({ map: window.Bluemap, root: document.querySelector("#map-container"), data, check, tick });
    check(!unexpected.length, "Unexpected requests " + unexpected.join(", "));
    status.textContent = "PASS — " + description;
  } catch (error) {
    status.textContent = "FAIL — " + error.message;
    throw error;
  } finally {
    window.Bluemap.dispose();
  }
};
