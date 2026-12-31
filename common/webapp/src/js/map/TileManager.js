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
import { Vector2, Scene, Group } from 'three';
import  { Tile } from './Tile.js';
import {alert, dispatchEvent, hashTile} from '../util/Utils.js';
import {TileMap} from "./TileMap.js";

const MAX_CONCURRENT_LOADS = 8;

// Walk complete rings in increasing distance order. Keep the iterator between
// requests so finding each next tile doesn't rescan the whole visible area.
function* tileSpiral(x, z, radius) {
    yield [x, z];
    for (let r = 1; r <= radius; r++) {
        for (let i = 1 - r; i <= r; i++) yield [x + r, z + i];
        for (let i = r - 1; i >= -r; i--) yield [x + i, z + r];
        for (let i = r - 1; i >= -r; i--) yield [x - r, z + i];
        for (let i = 1 - r; i <= r; i++) yield [x + i, z - r];
    }
}

export class TileManager {

    static tileMapSize = 100;
    static tileMapHalfSize = TileManager.tileMapSize / 2;

    /**
     * @param tileLoader {TileLoader | LowresTileLoader}
     * @param onTileLoad {function(Tile)}
     * @param onTileUnload {function(Tile)}
     * @param events {EventTarget}
     */
    constructor(tileLoader, onTileLoad = null, onTileUnload = null, events = null) {
        Object.defineProperty( this, 'isTileManager', { value: true } );

        this.sceneParent = new Scene();
        this.scene = new Group();
        this.sceneParent.add(this.scene);

        this.events = events;
        this.tileLoader = tileLoader;

        this.onTileLoad = onTileLoad || function(){};
        this.onTileUnload = onTileUnload || function(){};

        this.viewDistanceX = 1;
        this.viewDistanceZ = 1;
        this.centerTile = new Vector2(0, 0);

        this.currentlyLoading = 0;
        this.loadTimeout = null;
        this.tileQueue = null;

        //map of loaded tiles
        this.tiles = new Map();

        // a canvas that keeps track of the loaded tiles, used for shaders
        this.tileMap = new TileMap(TileManager.tileMapSize, TileManager.tileMapSize);

        this.unloaded = true;
    }

    /**
     * @param x {number}
     * @param z {number}
     * @param viewDistanceX {number}
     * @param viewDistanceZ {number}
     */
    loadAroundTile(x, z, viewDistanceX, viewDistanceZ) {
        if (![x, z, viewDistanceX, viewDistanceZ].every(Number.isFinite)) return;
        const moved = this.centerTile.x !== x || this.centerTile.y !== z;
        const resized = this.viewDistanceX !== viewDistanceX || this.viewDistanceZ !== viewDistanceZ;
        if (this.unloaded || moved || resized) {
            this.viewDistanceX = viewDistanceX;
            this.viewDistanceZ = viewDistanceZ;
            this.centerTile.set(x, z);

            if (viewDistanceX <= 0 || viewDistanceZ <= 0) {
                if (!this.unloaded) this.removeAllTiles();
                return;
            }

            this.unloaded = false;
            this.tileQueue = tileSpiral(x, z, Math.max(viewDistanceX, viewDistanceZ));
            this.removeFarTiles();
            this.tileMap.setAll(TileMap.EMPTY);
            this.tiles.forEach(tile => {
                if (tile.loaded) {
                    this.tileMap.setTile(tile.x - x + TileManager.tileMapHalfSize, tile.z - z + TileManager.tileMapHalfSize, TileMap.LOADED);
                }
            });
        }

        this.loadCloseTiles();
    }

    unload() {
        this.tileLoader.dispose();
        this.removeAllTiles();
    }

    removeFarTiles() {
        this.tiles.forEach((tile, hash, map) => {
            if (
                tile.x + this.viewDistanceX < this.centerTile.x ||
                tile.x - this.viewDistanceX > this.centerTile.x ||
                tile.z + this.viewDistanceZ < this.centerTile.y ||
                tile.z - this.viewDistanceZ > this.centerTile.y
            ) {
                tile.unload();
                map.delete(hash);
            }
        });
    }

    removeAllTiles() {
        this.unloaded = true;
        this.tileQueue = null;
        clearTimeout(this.loadTimeout);
        this.loadTimeout = null;
        this.tileMap.setAll(TileMap.EMPTY);

        this.tiles.forEach(tile => {
            tile.unload();
        });
        this.tiles.clear();
    }

    loadCloseTiles = () => {
        clearTimeout(this.loadTimeout);
        this.loadTimeout = null;
        if (this.loadNextTile() && this.currentlyLoading < MAX_CONCURRENT_LOADS) {
            this.loadTimeout = setTimeout(this.loadCloseTiles, 0);
        }
    }

    /**
     * @returns {boolean}
     */
    loadNextTile() {
        if (!this.tileQueue || this.currentlyLoading >= MAX_CONCURRENT_LOADS) return false;
        let next;
        while (!(next = this.tileQueue.next()).done) {
            if (this.tryLoadTile(...next.value)) return true;
        }
        this.tileQueue = null;
        return false;
    }

    /**
     * @param x {number}
     * @param z {number}
     * @returns {boolean}
     */
    tryLoadTile(x, z) {
        if (this.unloaded || this.currentlyLoading >= MAX_CONCURRENT_LOADS) return false;

        if (Math.abs(x - this.centerTile.x) > this.viewDistanceX) return false;
        if (Math.abs(z - this.centerTile.y) > this.viewDistanceZ) return false;

        let tileHash = hashTile(x, z);

        let tile = this.tiles.get(tileHash);
        if (tile !== undefined) return false;

        this.currentlyLoading++;

        tile = new Tile(x, z, this.handleLoadedTile, this.handleUnloadedTile);
        this.tiles.set(tileHash, tile);
        tile.load(this.tileLoader)
            .then(() => {
                if (this.unloaded || !tile.loaded) return;
                dispatchEvent(this.events, "bluemapTileLoaded", {
                    tileManager: this,
                    tile: tile
                });
            })
            .catch(error => alert(this.events, error, "warning"))
            .finally(() => {
                this.currentlyLoading--;
                if (this.tileQueue && this.loadTimeout === null) {
                    this.loadTimeout = setTimeout(this.loadCloseTiles, 0);
                }
            });

        return true;
    }

    handleLoadedTile = tile => {
        this.tileMap.setTile(tile.x - this.centerTile.x + TileManager.tileMapHalfSize, tile.z - this.centerTile.y + TileManager.tileMapHalfSize, TileMap.LOADED);

        this.scene.add(tile.model);
        this.onTileLoad(tile);
    }

    handleUnloadedTile = tile => {
        this.tileMap.setTile(tile.x - this.centerTile.x + TileManager.tileMapHalfSize, tile.z - this.centerTile.y + TileManager.tileMapHalfSize, TileMap.EMPTY);

        this.scene.remove(tile.model);
        this.onTileUnload(tile);
    }
}
