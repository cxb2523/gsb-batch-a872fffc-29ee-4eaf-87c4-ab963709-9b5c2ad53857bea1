// The input store resolves its defaults on import. Set the platform before importing any tests;
// platform-specific cases can still pass a platform explicitly or stub navigator in their case.
Object.defineProperty(globalThis.navigator, 'platform', { configurable: true, value: 'Win32' });
