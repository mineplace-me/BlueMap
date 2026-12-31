import parseHocon from 'hocon-parser'

/**
 * Converts a given value to JSON and writes it to the given key in
 * localStorage. A sandboxed embed or a full quota can prevent saving.
 * @returns {boolean} Whether the setting was persisted.
 */
export const setLocalStorage = (key, value) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
};

/**
 * Fetches the value from a given key from localStorage. If the stored value is
 * in JSON format, the parsed value will be returned.
 */
export const getLocalStorage = key => {
    let value;
    try {
        value = localStorage.getItem(key);
    } catch {
        // Some browsers deny access to the localStorage property itself.
        return undefined;
    }

    // return undefined for not defined values
    // because "null" might be ambiguous if there is actually "null" stored for that key
    if (value == null) return undefined;

    try {
        return JSON.parse(value);
    } catch(e) {
        return value;
    }
};

export const round = (value, precision) => {
    let f = Math.pow(10, precision);
    return Math.round(value * f) / f;
}

export const fetchHocon = async (url, signal) => {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`Could not load ${url} (HTTP ${response.status}).`);
    return parseHocon(await response.text());
}
