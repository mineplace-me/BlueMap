/*
 * This file is part of BlueMap, licensed under the MIT License (MIT).
 *
 * Copyright (c) Blue (Lukas Rieger) <https://bluecolored.de>
 * Copyright (c) contributors
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import "./BlueMap";
import {MapViewer} from "./MapViewer";
import {MapControls} from "./controls/map/MapControls";
import {FreeFlightControls} from "./controls/freeflight/FreeFlightControls";
import {MathUtils, Vector3} from "three";
import {Map as BlueMapMap} from "./map/Map";
import {alert, animate, dispatchEvent, EasingFunctions} from "./util/Utils";
import {MainMenu} from "./MainMenu";
import {PopupMarker} from "./PopupMarker";
import {MarkerSet} from "./markers/MarkerSet";
import {getLocalStorage, round, setLocalStorage} from "./Utils";
import {RevalidatingFileLoader} from "./util/RevalidatingFileLoader";
import {i18n, setLanguage} from "../i18n";
import {PlayerMarkerManager} from "./markers/PlayerMarkerManager";
import {NormalMarkerManager} from "./markers/NormalMarkerManager";
import {reactive} from "vue";

export class BlueMapApp {

    /**
     * @param rootElement {Element}
     */
    constructor(rootElement, signal) {
        this.events = rootElement;
        this.signal = signal;
        this.disposed = false;
        this.fileLoader = new RevalidatingFileLoader();
        this.pageAssets = [];
        this.originalThemes = null;

        this.mapViewer = new MapViewer(rootElement, this.events);

        this.mapControls = new MapControls(this.mapViewer.renderer.domElement, rootElement);
        this.freeFlightControls = new FreeFlightControls(this.mapViewer.renderer.domElement);

        /** @type {PlayerMarkerManager} */
        this.playerMarkerManager = null;
        /** @type {NormalMarkerManager} */
        this.markerFileManager = null;

        /** @type {{
         *      version: string,
         *      useCookies: boolean,
         *      defaultToFlatView: boolean,
         *      resolutionDefault: number,
         *      minZoomDistance: number,
         *      maxZoomDistance: number,
         *      hiresSliderMax: number,
         *      hiresSliderDefault: number,
         *      hiresSliderMin: number,
         *      lowresSliderMax: number,
         *      lowresSliderDefault: number,
         *      lowresSliderMin: number,
         *      startLocation: string,
         *      mapDataRoot: string,
         *      liveDataRoot: string,
         *      maps: string[],
         *      scripts: string[],
         *      styles: string[]
         *  }}
         **/
        this.settings = null;
        this.savedUserSettings = new Map();

        /** @type BlueMapMap[] */
        this.maps = [];
        /** @type Map<BlueMapMap> */
        this.mapsMap = new Map();

        this.lastCameraMove = 0;

        this.mainMenu = reactive(new MainMenu());

        this.appState = reactive({
            controls: {
                state: "perspective",
                mouseSensitivity: 1,
                showZoomButtons: true,
                invertMouse: false,
                pauseTileLoading: false
            },
            menu: this.mainMenu,
            maps: [],
            theme: null,
            screenshot: {
                clipboard: true
            },
            debug: false
        });

        // init
        this.updateControlsSettings();
        document.addEventListener("fullscreenchange", this.fullscreenChanged);

        // popup on click
        this.popupMarkerSet = new MarkerSet("bm-popup-set");
        this.popupMarkerSet.data.toggleable = false;
        this.popupMarker = new PopupMarker("bm-popup", this.appState, this.events);
        this.popupMarkerSet.add(this.popupMarker);
        this.mapViewer.markers.add(this.popupMarkerSet);

        this.updateLoop = null;

        this.hashUpdateTimeout = null;
        this.viewAnimation = null;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.fileLoader.abort();
        clearTimeout(this.updateLoop);
        clearTimeout(this.hashUpdateTimeout);
        window.removeEventListener("hashchange", this.loadPageAddress);
        document.removeEventListener("fullscreenchange", this.fullscreenChanged);
        this.events.removeEventListener("bluemapCameraMoved", this.cameraMoved);
        this.events.removeEventListener("bluemapMapInteraction", this.mapInteraction);
        this.viewAnimation?.cancel();
        this.sunlightAnimation?.cancel();
        this.playerMarkerManager?.dispose();
        this.markerFileManager?.dispose();
        const current = this.mapViewer.map;
        this.mapViewer.dispose();
        this.mapControls.hammer.destroy();
        this.freeFlightControls.hammer.destroy();
        for (const map of this.maps) if (map !== current) map.dispose();
        this.maps = [];
        this.mapsMap.clear();
        this.appState.maps.length = 0;
        for (const asset of this.pageAssets) asset.remove();
        this.pageAssets.length = 0;
        if (this.originalThemes) {
            this.setTheme(null);
            this.mapViewer.rootElement.classList.add(...this.originalThemes);
        }
    }


    /**
     * @returns {Promise<void|never>}
     */
    async load() {
        if (this.disposed) return;
        let oldMaps = this.maps;
        this.maps = [];
        this.appState.maps.splice(0, this.appState.maps.length);
        this.mapsMap.clear();
        this.failedSwitch = null;

        // load settings
        await this.getSettings();
        if (this.disposed) return;
        this.mapControls.minDistance = this.settings.minZoomDistance;
        this.mapControls.maxDistance = this.settings.maxZoomDistance;

        // load settings-styles
        if (this.settings.styles) for (let styleUrl of this.settings.styles) {
            let styleElement = document.createElement("link");
            styleElement.rel = "stylesheet";
            styleElement.href = styleUrl;
            alert(this.events, "Loading style: " + styleUrl, "fine");
            if (this.disposed) return;
            document.head.appendChild(styleElement);
            this.pageAssets.push(styleElement);
        }

        // unload loaded maps
        await this.mapViewer.switchMap(null);
        oldMaps.forEach(map => map.dispose());
        if (this.disposed) return;

        // load user settings
        await this.loadUserSettings();
        if (this.disposed) return;

        // load maps
        // Track maps immediately so disposal also cancels their initial settings requests.
        await this.loadMaps(this.maps);
        if (this.disposed) return;
        for (let map of this.maps) {
            this.mapsMap.set(map.data.id, map);
            this.appState.maps.push(map.data);
        }

        // Try each configured world at most once. If none is available, let
        // the user retry their original destination, including its camera.
        if (!await this.loadPageAddress() && !this.mapViewer.map && !this.disposed) {
            let preferred = this.failedSwitch;
            for (const map of this.maps) {
                if (map.data.id === preferred?.mapId) continue;
                try {
                    await this.switchMap(map.data.id);
                    break;
                } catch (error) {
                    if (this.disposed) return;
                    preferred ??= this.failedSwitch;
                    alert(this.events, error, "warning");
                }
            }
            if (!this.mapViewer.map) this.failedSwitch = preferred;
        }

        if (this.disposed) return;
        // map position address
        window.addEventListener("hashchange", this.loadPageAddress);
        this.events.addEventListener("bluemapCameraMoved", this.cameraMoved);
        this.events.addEventListener("bluemapMapInteraction", this.mapInteraction);

        // start app update loop
        if(this.updateLoop) clearTimeout(this.updateLoop);
        this.updateLoop = setTimeout(this.update, 1000);

        // save user settings
        this.saveUserSettings();

        // load settings-scripts
        if (this.settings.scripts) for (let scriptUrl of this.settings.scripts) {
            let scriptElement = document.createElement("script");
            scriptElement.src = scriptUrl;
            alert(this.events, "Loading script: " + scriptUrl, "fine");
            if (this.disposed) return;
            document.body.appendChild(scriptElement);
            this.pageAssets.push(scriptElement);
        }
    }

    update = async () => {
        if (this.disposed) return;
        try {
            await this.followPlayerMarkerWorld();
        } catch (error) {
            if (!this.disposed) alert(this.events, error, "warning");
        } finally {
            if (!this.disposed) this.updateLoop = setTimeout(this.update, 1000);
        }
    }

    async followPlayerMarkerWorld() {
        const controls = this.mapViewer.controlsManager.controls;
        const player = controls?.data.followingPlayer;
        if (!this.mapViewer.map || !player) return;
        if (player.removed) {
            const replacement = this.playerMarkerManager?.getPlayerMarker(player.playerUuid);
            if (replacement) controls.followPlayerMarker(replacement);
            else controls.stopFollowingPlayerMarker();
        } else if (player.foreign) {
            await this.selectMarker(player, { follow: true, continuing: true });
        }
    }

    async selectMarker(marker, { follow = false, continuing = false } = {}) {
        const cm = this.mapViewer.controlsManager;
        const selection = this.markerSelection = Symbol();
        if (!continuing) {
            cm.controls?.stopFollowingPlayerMarker?.();
            if (cm.controls) this.viewAnimation?.cancel();
        }

        if (marker.type === "player" && marker.foreign) {
            const source = this.mapRequest;
            const destination = await this.findPlayerMap(marker.playerUuid);
            if (this.disposed || marker.removed || selection !== this.markerSelection || source !== this.mapRequest) return;
            if (continuing && (cm.controls?.data.followingPlayer !== marker || !marker.foreign)) return;
            if (!destination) {
                if (continuing) cm.controls.stopFollowingPlayerMarker();
                return;
            }

            if (continuing) this.mainMenu.closeAll();
            const keepControls = continuing && destination.hasView(this.appState.controls.state);
            const switching = this.switchMap(destination.data.id, !continuing);
            const request = this.mapRequest;
            try {
                await switching;
            } catch (error) {
                if (!this.disposed && request === this.mapRequest) alert(this.events, error, "warning");
                return;
            }
            if (this.disposed || selection !== this.markerSelection || request !== this.mapRequest) return;
            if (keepControls && cm.controls?.data.followingPlayer !== marker) return;
            // The old entry was hidden and belongs to the previous world's player set.
            marker = this.playerMarkerManager.getPlayerMarker(marker.playerUuid)?.data;
        }

        if (!marker?.visible) {
            if (continuing) cm.controls?.stopFollowingPlayerMarker?.();
            return;
        }
        if (follow && marker.type === "player") cm.controls?.followPlayerMarker?.(marker);
        cm.position.copy(marker.position);
    }

    async findPlayerMap(playerUuid) {
        if (this.maps.length >= 20) return null;
        for (const map of this.maps) {
            try {
                const data = await this.loadPlayerData(map);
                if (this.disposed) return null;
                if (Array.isArray(data.players) && data.players.some(p => p.uuid === playerUuid && !p.foreign)) return map;
            } catch (error) {
                if (this.disposed) return null;
                // Live data can be disabled for individual worlds.
                alert(this.events, error, "warning");
            }
        }
        return null;
    }

    /**
     * @param mapId {String}
     * @param resetCamera {boolean}
     * @param location {object|null} Initial camera from a shared map link
     * @returns {Promise<void>}
     */
    async switchMap(mapId, resetCamera = true, location = null) {
        if (this.disposed) return;
        let map = this.mapsMap.get(mapId);
        if (!map) return Promise.reject(`There is no map with the id "${mapId}" loaded!`);
        const request = this.mapRequest = Symbol();

        this.sunlightAnimation?.cancel();
        this.popupMarker.reset();
        if (this.playerMarkerManager) this.playerMarkerManager.dispose();
        if (this.markerFileManager) this.markerFileManager.dispose();

        this.failedSwitch = null;
        try {
            await this.mapViewer.switchMap(map);
        } catch (error) {
            if (this.disposed || this.mapRequest !== request) return;
            this.failedSwitch = { mapId, resetCamera, location };
            this.viewAnimation?.cancel();
            this.mapViewer.controlsManager.controls = null;
            clearTimeout(this.hashUpdateTimeout);
            throw error;
        }
        if (this.disposed || this.mapRequest !== request || this.mapViewer.map !== map) return;

        // A slow live-data request must never apply an older camera after a later link.
        if (location && map.hasView(location.mode)) this.applyLocation(location);
        else if (resetCamera || !map.hasView(this.appState.controls.state)) this.resetCamera();
        else {
            // A retry after a failed refresh resumes the previous camera.
            const manager = this.mapViewer.controlsManager;
            if (!manager.controls) {
                manager.controls = this.appState.controls.state === "free" ? this.freeFlightControls : this.mapControls;
            }
            this.updatePageAddress();
        }

        await Promise.all([
            this.initPlayerMarkerManager(),
            this.initMarkerFileManager()
        ]);
        if (!this.disposed && this.mapRequest === request) {
            dispatchEvent(this.events, "bluemapMapReady", { map });
        }
    }

    clampDistance(distance) {
        return MathUtils.clamp(distance, this.mapControls.minDistance, this.mapControls.maxDistance);
    }

    resetCamera() {
        const map = this.mapViewer.map;
        if (!map) return;
        this.viewAnimation?.cancel();

        const controls = this.mapViewer.controlsManager;
        controls.position.set(map.data.startPos.x, 0, map.data.startPos.z);
        controls.distance = this.clampDistance(1500);
        controls.angle = 0;
        controls.rotation = 0;
        controls.tilt = 0;
        controls.ortho = 0;

        controls.controls = this.mapControls;
        this.appState.controls.state = "perspective";

        if (this.settings.defaultToFlatView && map.hasView("flat")) {
            this.setFlatView();
        }

        else if (!map.hasView("perspective")) {
            if (map.hasView("flat"))
                this.setFlatView();
            else
                this.setFreeFlight();
        }

        this.updatePageAddress();
    }

    /**
     * @returns Promise<BlueMapMap[]>
     */
    async loadMaps(maps = []) {
        let settings = this.settings;

        // create maps
        if (settings.maps !== undefined){
            let loadingPromises = settings.maps.map(mapId => {
                let map = new BlueMapMap(mapId, settings.mapDataRoot + "/" + mapId, settings.liveDataRoot + "/" + mapId, this.loadBlocker, this.mapViewer.events);
                maps.push(map);

                return map.loadSettings(this.mapViewer.revalidatedUrls)
                    .catch(error => {
                        if (!this.disposed) alert(this.events, `Failed to load settings for map '${map.data.id}':` + error, "warning");
                    });
            })

            await Promise.all(loadingPromises);
        }

        // sort maps
        maps.sort((map1, map2) => {
            let sort = map1.data.sorting - map2.data.sorting;
            if (isNaN(sort)) return 0;
            return sort;
        });

        return maps;
    }

    async getSettings() {
        if (!this.settings){
            let loaded = await this.loadSettings();
            if (this.disposed) return;
            if (!loaded || typeof loaded !== "object" || Array.isArray(loaded) ||
                (loaded.maps !== undefined && (!Array.isArray(loaded.maps) ||
                    loaded.maps.some(id => typeof id !== "string" || !id)))) {
                throw new Error("Check the map list in settings.json.");
            }
            this.settings = {
                version: "?",
                useCookies: false,
                defaultToFlatView: false,
                resolutionDefault: 1.0,
                minZoomDistance: 5,
                maxZoomDistance: 100000,
                hiresSliderMax: 500,
                hiresSliderDefault: 100,
                hiresSliderMin: 100,
                lowresSliderMax: 7000,
                lowresSliderDefault: 2000,
                lowresSliderMin: 500,
                mapDataRoot: "maps",
                liveDataRoot: "maps",
                maps: [
                    "world",
                    "world_the_end",
                    "world_nether"
                ],
                scripts: [],
                styles: [],
                ...loaded
            };
        }

        return this.settings;
    }

    /**
     * @returns {Promise<Object>}
     */
    loadSettings() {
        return new Promise((resolve, reject) => {
            const loader = this.fileLoader;
            loader.setRevalidatedUrls(new Set()); // force no-cache requests
            loader.setResponseType("json");
            loader.load("settings.json",
                resolve,
                () => {},
                () => reject(new Error("Could not load settings.json. Check the map configuration and try again."))
            );
        });
    }

    /**
     * @param map {BlueMapMap}
     * @returns {Promise<Object>}
     */
    loadPlayerData(map) {
        return new Promise((resolve, reject) => {
            const url = map.data.liveDataRoot + "/live/players.json";
            const loader = this.fileLoader;
            loader.setRevalidatedUrls(new Set()); // force no-cache requests
            loader.setResponseType("json");
            loader.load(url,
                fileData => {
                    if (!fileData) reject(`Failed to parse '${url}'!`);
                    else resolve(fileData);
                },
                () => {},
                () => reject(`Failed to load '${url}'!`)
            )
        });
    }

    initPlayerMarkerManager() {
        if (this.playerMarkerManager)
            this.playerMarkerManager.dispose()

        const map = this.mapViewer.map;
        if (!map) return;

        const manager = new PlayerMarkerManager(
            this.mapViewer.markers,
            map.data.liveDataRoot + "/live/players.json",
            map.data.mapDataRoot + "/assets/playerheads/",
            this.events
        );
        this.playerMarkerManager = manager;
        return manager.update()
            .then(() => {
                manager.setAutoUpdateInterval(1000);
            })
            .catch(e => {
                alert(this.events, e, "warning");
                manager.dispose();
            });
    }

    initMarkerFileManager() {
        if (this.markerFileManager)
            this.markerFileManager.dispose();

        const map = this.mapViewer.map;
        if (!map) return;

        const manager = new NormalMarkerManager(this.mapViewer.markers, map.data.liveDataRoot + "/live/markers.json", this.events);
        this.markerFileManager = manager;
        return manager.update()
            .then(() => {
                manager.setAutoUpdateInterval(1000 * 10);
            })
            .catch(e => {
                alert(this.events, e, "warning");
                manager.dispose();
            });
    }

    updateControlsSettings() {
        let mouseInvert = this.appState.controls.invertMouse ? -1 : 1;

        this.freeFlightControls.mouseRotate.speedCapture = -1.5 * this.appState.controls.mouseSensitivity;
        this.freeFlightControls.mouseAngle.speedCapture = -1.5 * this.appState.controls.mouseSensitivity * mouseInvert;
        this.freeFlightControls.mouseRotate.speedRight = -2 * this.appState.controls.mouseSensitivity;
        this.freeFlightControls.mouseAngle.speedRight = -2 * this.appState.controls.mouseSensitivity * mouseInvert;
    }

    fullscreenChanged = () => {
        if (document.fullscreenElement) this.mainMenu.closeAll();
    }

    setPerspectiveView(transition = 0, minDistance = 5) {
        if (!this.mapViewer.map) return;
        if (!this.mapViewer.map.data.perspectiveView) return;
        if (this.viewAnimation) this.viewAnimation.cancel();

        let cm = this.mapViewer.controlsManager;
        cm.controls = null;
        this.appState.controls.state = "perspective";

        let startDistance = cm.distance;
        let targetDistance = this.clampDistance(Math.max(5, Number(minDistance) || 0, startDistance));

        let startY = cm.position.y;
        let targetY = MathUtils.lerp(this.mapViewer.map.terrainHeightAt(cm.position.x, cm.position.z) + 3, 0, Math.min(targetDistance / 500, 1));

        let startAngle = cm.angle;
        let targetAngle = Math.min(Math.PI / 2, startAngle, MapControls.getMaxPerspectiveAngleForDistance(targetDistance));

        let startOrtho = cm.ortho;
        let startTilt = cm.tilt;

        this.viewAnimation = animate(p => {
            let ep = EasingFunctions.easeInOutQuad(p);
            cm.position.y = MathUtils.lerp(startY, targetY, ep);
            cm.distance = MathUtils.lerp(startDistance, targetDistance, ep);
            cm.angle = MathUtils.lerp(startAngle, targetAngle, ep);
            cm.ortho = MathUtils.lerp(startOrtho, 0, p);
            cm.tilt = MathUtils.lerp(startTilt, 0, ep);
        }, transition, finished => {
            this.mapControls.reset();
            if (finished){
                cm.controls = this.mapControls;
                this.updatePageAddress();
            }
        });
    }

    setFlatView(transition = 0, minDistance = 5) {
        if (!this.mapViewer.map) return;
        if (!this.mapViewer.map.data.flatView) return;
        if (this.viewAnimation) this.viewAnimation.cancel();

        let cm = this.mapViewer.controlsManager;
        cm.controls = null;
        this.appState.controls.state = "flat";

        let startDistance = cm.distance;
        let targetDistance = this.clampDistance(Math.max(5, Number(minDistance) || 0, startDistance));

        let startRotation = cm.rotation;
        let startAngle = cm.angle;
        let startOrtho = cm.ortho;
        let startTilt = cm.tilt;

        this.viewAnimation = animate(p => {
            let ep = EasingFunctions.easeInOutQuad(p);
            cm.distance = MathUtils.lerp(startDistance, targetDistance, ep);
            cm.rotation = MathUtils.lerp(startRotation, 0, ep);
            cm.angle = MathUtils.lerp(startAngle, 0, ep);
            cm.ortho = MathUtils.lerp(startOrtho, 1, p);
            cm.tilt = MathUtils.lerp(startTilt, 0, ep);
        }, transition, finished => {
            this.mapControls.reset();
            if (finished){
                cm.controls = this.mapControls;
                this.updatePageAddress();
            }
        });
    }

    setFreeFlight(transition = 0, targetY = undefined) {
        if (!this.mapViewer.map) return;
        if (!this.mapViewer.map.data.freeFlightView) return;
        if (this.viewAnimation) this.viewAnimation.cancel();

        let cm = this.mapViewer.controlsManager;
        cm.controls = null;
        this.appState.controls.state = "free";

        let startDistance = cm.distance;

        let startY = cm.position.y;
        if (!Number.isFinite(targetY)) {
            const ground = this.mapViewer.map.terrainHeightAt(cm.position.x, cm.position.z);
            targetY = ground === false ? startY : ground + 3;
        }

        let startAngle = cm.angle;
        let targetAngle = Math.PI / 2;

        let startOrtho = cm.ortho;
        let startTilt = cm.tilt;

        this.viewAnimation = animate(p => {
            let ep = EasingFunctions.easeInOutQuad(p);
            cm.position.y = MathUtils.lerp(startY, targetY, ep);
            cm.distance = MathUtils.lerp(startDistance, 0, ep);
            cm.angle = MathUtils.lerp(startAngle, targetAngle, ep);
            cm.ortho = MathUtils.lerp(startOrtho, 0, Math.min(p * 2, 1));
            cm.tilt = MathUtils.lerp(startTilt, 0, ep);
        }, transition, finished => {
            if (finished){
                cm.controls = this.freeFlightControls;
                this.updatePageAddress();
            }
        });
    }

    setSunlightStrength(value, transition = 0) {
        const target = Number(value);
        if (this.disposed || !Number.isFinite(target)) return;
        this.sunlightAnimation?.cancel();
        const light = this.mapViewer.data.uniforms.sunlightStrength;
        const start = light.value;
        this.sunlightAnimation = animate(progress => {
            light.value = MathUtils.lerp(start, target, EasingFunctions.easeOutQuad(progress));
            this.mapViewer.redraw();
        }, transition);
    }

    setChunkBorders(chunkBorders) {
        this.mapViewer.data.uniforms.chunkBorders.value = chunkBorders;
    }

    setDebug(debug) {
        this.appState.debug = debug;

        if (debug){
            this.mapViewer.stats.showPanel(0);
        } else {
            this.mapViewer.stats.showPanel(-1);
        }
    }

    setTheme(theme) {
        this.originalThemes ??= [...this.mapViewer.rootElement.classList].filter(name =>
            ["theme-dark", "theme-light", "theme-contrast"].includes(name));
        this.appState.theme = theme;

        if (theme === "light") {
            this.mapViewer.rootElement.classList.remove("theme-dark");
            this.mapViewer.rootElement.classList.remove("theme-contrast");
            this.mapViewer.rootElement.classList.add("theme-light");
        }
        else if (theme === "dark") {
            this.mapViewer.rootElement.classList.remove("theme-light");
            this.mapViewer.rootElement.classList.remove("theme-contrast");
            this.mapViewer.rootElement.classList.add("theme-dark");
        }
        else if (theme === "contrast") {
            this.mapViewer.rootElement.classList.remove("theme-light");
            this.mapViewer.rootElement.classList.remove("theme-dark");
            this.mapViewer.rootElement.classList.add("theme-contrast");
        }
        else {
            this.mapViewer.rootElement.classList.remove("theme-light");
            this.mapViewer.rootElement.classList.remove("theme-dark");
            this.mapViewer.rootElement.classList.remove("theme-contrast");
        }
    }

    setScreenshotClipboard(clipboard) {
        this.appState.screenshot.clipboard = clipboard;
    }

    async updateMap() {
        if (this.disposed) return;
        try {
            this.mapViewer.clearTileCache();
            if (this.failedSwitch) {
                const { mapId, resetCamera, location } = this.failedSwitch;
                await this.switchMap(mapId, resetCamera, location);
            } else if (this.mapViewer.map) {
                await this.switchMap(this.mapViewer.map.data.id, false);
            }
            this.saveUserSettings();
        } catch (e) {
            alert(this.events, e, "error");
        }
    }

    resetSettings() {
        this.saveUserSetting("resetSettings", true);
        location.reload();
    }

    async loadUserSettings(){
        this.mapViewer.superSampling = this.settings.resolutionDefault;
        if (!isNaN(this.settings.hiresSliderDefault)) this.mapViewer.data.loadedHiresViewDistance = this.settings.hiresSliderDefault;
        if (!isNaN(this.settings.lowresSliderDefault)) this.mapViewer.data.loadedLowresViewDistance = this.settings.lowresSliderDefault;

        if (!this.settings.useCookies) return;

        if (this.loadUserSetting("resetSettings", false)) {
            alert(this.events, "Settings reset!", "info");
            this.saveUserSettings();
            return;
        }

        // If it's a reload, we assume the user is troubleshooting and actually
        // wants to fully refresh the map.
        const entry = performance.getEntriesByType?.("navigation")?.[0];
        if (entry?.type === "reload") {
            this.mapViewer.clearTileCache();
        }

        this.mapViewer.superSampling = this.loadUserSetting("superSampling", this.mapViewer.data.superSampling);
        this.mapViewer.data.loadedHiresViewDistance = this.loadUserSetting("hiresViewDistance", this.mapViewer.data.loadedHiresViewDistance);
        this.mapViewer.data.loadedLowresViewDistance = this.loadUserSetting("lowresViewDistance", this.mapViewer.data.loadedLowresViewDistance);
        this.mapViewer.updateLoadedMapArea();
        this.appState.controls.mouseSensitivity = this.loadUserSetting("mouseSensitivity", this.appState.controls.mouseSensitivity);
        this.appState.controls.invertMouse = this.loadUserSetting("invertMouse", this.appState.controls.invertMouse);
        this.appState.controls.pauseTileLoading = this.loadUserSetting("pauseTileLoading", this.appState.controls.pauseTileLoading);
        this.appState.controls.showZoomButtons = this.loadUserSetting("showZoomButtons", this.appState.controls.showZoomButtons);
        this.updateControlsSettings();
        this.setTheme(this.loadUserSetting("theme", this.appState.theme));
        this.setScreenshotClipboard(this.loadUserSetting("screenshotClipboard", this.appState.screenshot.clipboard));
        await setLanguage(this.loadUserSetting("lang", i18n.locale.value), this.signal);
        if (this.disposed) return;
        this.setChunkBorders(this.loadUserSetting("chunkBorders", this.mapViewer.data.uniforms.chunkBorders.value))
        this.setDebug(this.loadUserSetting("debug", this.appState.debug));

        alert(this.events, "Settings loaded!", "info");
    }

    saveUserSettings() {
        if (this.disposed || !this.settings?.useCookies) return;

        const settings = {
            resetSettings: false,
            superSampling: this.mapViewer.data.superSampling,
            hiresViewDistance: this.mapViewer.data.loadedHiresViewDistance,
            lowresViewDistance: this.mapViewer.data.loadedLowresViewDistance,
            mouseSensitivity: this.appState.controls.mouseSensitivity,
            invertMouse: this.appState.controls.invertMouse,
            pauseTileLoading: this.appState.controls.pauseTileLoading,
            showZoomButtons: this.appState.controls.showZoomButtons,
            theme: this.appState.theme,
            screenshotClipboard: this.appState.screenshot.clipboard,
            lang: i18n.locale.value,
            chunkBorders: this.mapViewer.data.uniforms.chunkBorders.value,
            debug: this.appState.debug
        };
        let saved = true;
        for (const [key, value] of Object.entries(settings)) {
            if (!this.saveUserSetting(key, value)) saved = false;
        }
        if (saved) alert(this.events, "Settings saved!", "info");
    }

    loadUserSetting(key, defaultValue) {
        const value = getLocalStorage("bluemap-" + key);
        if (value === undefined) return defaultValue;
        if (defaultValue !== null && typeof value !== typeof defaultValue) return defaultValue;
        if (typeof value === "number" && !Number.isFinite(value)) return defaultValue;
        return value;
    }

    saveUserSetting(key, value) {
        if (this.savedUserSettings.get(key) === value) return true;
        if (!setLocalStorage("bluemap-" + key, value)) return false;
        this.savedUserSettings.set(key, value);
        return true;
    }

    cameraMoved = () => {
        if (this.hashUpdateTimeout) clearTimeout(this.hashUpdateTimeout);
        this.hashUpdateTimeout = setTimeout(this.updatePageAddress, 1500);
        this.lastCameraMove = Date.now();
    }

    loadBlocker = async () => {
        if (this.disposed || !this.appState.controls.pauseTileLoading) return;

        let timeToWait;
        do {
            let timeSinceLastMove = Date.now() - this.lastCameraMove;
            timeToWait = 250 - timeSinceLastMove;
            if (timeToWait > 0) await this.sleep(timeToWait);
        } while (!this.disposed && timeToWait > 0);
    }

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    updatePageAddress = () => {
        if (this.disposed) return;
        let hash = "#";

        if (this.mapViewer.map) {
            hash += encodeURIComponent(this.mapViewer.map.data.id);

            let controls = this.mapViewer.controlsManager;
            hash += ":" + round(controls.position.x, 0);
            hash += ":" + round(controls.position.y, 0);
            hash += ":" + round(controls.position.z, 0);
            hash += ":" + round(controls.distance, 0);
            hash += ":" + round(controls.rotation, 2);
            hash += ":" + round(controls.angle, 2);
            hash += ":" + round(controls.tilt, 2);
            hash += ":" + round(controls.ortho, 0);
            hash += ":" + this.appState.controls.state;
        }

        try {
            history.replaceState(history.state, "", hash);
        } catch (error) {
            // An embedded host may prohibit URL changes. Keep navigation usable.
            if (error.name !== "SecurityError") throw error;
        }
    }

    loadPageAddress = async () => {
        const hash = window.location.hash.substring(1) || this.settings.startLocation || "";
        const values = hash.split(":");
        if (values.length !== 1 && values.length !== 10) return false;

        let map;
        try {
            map = this.mapsMap.get(decodeURIComponent(values[0]));
        } catch {
            return false;
        }
        if (!map) return false;

        // Validate the entire link before switching worlds or stopping active controls.
        let location = null;
        if (values.length === 10) {
            const mode = values[9];
            if (!map.hasView(mode)) return false;
            const numbers = values.slice(1, 9).map(v => v.trim() ? Number(v) : NaN);
            if (numbers.some(v => !Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)) return false;
            const [x, y, z, distance, rotation, angle, tilt, ortho] = numbers;
            if (distance < 0 || ortho < 0 || ortho > 1) return false;
            location = { mode, x, y, z, distance, rotation, angle, tilt };
        }

        if (this.mapViewer.map !== map || !map.isLoaded) {
            try {
                await this.switchMap(map.data.id, true, location);
                return !this.disposed && this.mapViewer.map === map && map.isLoaded;
            } catch (error) {
                if (!this.disposed) alert(this.events, error, "warning");
                return false;
            }
        }
        if (location) this.applyLocation(location);
        return true;
    }

    applyLocation({ mode, x, y, z, distance, rotation, angle, tilt }) {
        this.markerSelection = null;
        this.viewAnimation?.cancel();
        const controls = this.mapViewer.controlsManager;
        controls.controls = mode === "free" ? this.freeFlightControls : this.mapControls;
        this.appState.controls.state = mode;
        controls.position.set(x, y, z);
        controls.distance = mode === "free" ? 0 : this.clampDistance(distance);
        controls.rotation = rotation;
        controls.angle = mode === "flat" ? 0 : MathUtils.clamp(angle, 0, mode === "free" ? Math.PI : Math.PI / 2);
        controls.tilt = tilt;
        controls.ortho = mode === "flat" ? 1 : 0;

        this.updatePageAddress();
        this.mapViewer.loadMapArea(x, z);
    }

    mapInteraction = event => {
        if (event.detail.data.doubleTap) {
            let cm = this.mapViewer.controlsManager;
            if (!cm.controls) return;
            let pos = event.detail.hit?.point || event.detail.object?.getWorldPosition(new Vector3());
            if (!pos) return;

            let startDistance = cm.distance;
            let targetDistance = this.clampDistance(startDistance * 0.25);

            let startX = cm.position.x;
            let targetX = pos.x;

            let startZ = cm.position.z;
            let targetZ = pos.z;

            this.viewAnimation?.cancel();
            this.viewAnimation = animate(p => {
                let ep = EasingFunctions.easeInOutQuad(p);
                cm.distance = MathUtils.lerp(startDistance, targetDistance, ep);
                cm.position.x = MathUtils.lerp(startX, targetX, ep);
                cm.position.z = MathUtils.lerp(startZ, targetZ, ep);
            }, 500);
        }
    }

    get canCopyScreenshot() {
        try {
            return typeof navigator.clipboard?.write === "function" && typeof window.ClipboardItem === "function";
        } catch {
            return false;
        }
    }

    takeScreenshot = async () => {
        if (this.disposed) return;
        const canvas = this.mapViewer.renderer.domElement;
        try {
            const link = document.createElement("a");
            link.download = "bluemap-screenshot.png";
            link.href = canvas.toDataURL("image/png");
            link.click();
        } catch (error) {
            alert(this.events, "Failed to download screenshot: " + error, "error");
            return;
        }

        // Image clipboard support is optional, especially inside an iframe.
        if (!this.appState.screenshot.clipboard || !this.canCopyScreenshot) return;
        try {
            const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
            if (this.disposed) return;
            if (!blob) throw new Error("Could not encode the screenshot.");
            await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
        } catch (error) {
            if (!this.disposed) alert(this.events, "Failed to copy screenshot to clipboard: " + error, "warning");
        }
    }

}
