import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { PublisherGithub } from '@electron-forge/publisher-github';
import { copyRuntimeModules } from './build/runtimeModules';
import path from 'node:path';
import { execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

const config: ForgeConfig = {
  packagerConfig: {
    asar: true, icon: path.resolve('assets/kite.ico'), executableName: 'Kite',
    // kite-native (capture, input hooks, sound cues) ships next to app.asar as resources/kite-native.exe.
    ...(process.platform === 'win32' ? { extraResource: [path.resolve('native/target/release/kite-native.exe')] } : {}),
    ...(process.env.WINDOWS_CERTIFICATE_FILE ? { windowsSign: { certificateFile: process.env.WINDOWS_CERTIFICATE_FILE, certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD } } : {}),
  },
  rebuildConfig: { force: true },
  hooks: { generateAssets: async () => {
    // Build kite-native before `start` and `package` (Windows). Without cargo, an existing build is used.
    if (process.platform !== 'win32') return;
    const exe = path.resolve('native/target/release/kite-native.exe');
    try { execSync('cargo build --release --manifest-path native/Cargo.toml', { stdio: 'inherit' }); }
    catch (error) { if (!(await fs.stat(exe).catch((): null => null))) throw error; console.warn('[native] cargo build failed; using the existing kite-native.exe'); }
  }, packageAfterCopy: async (_config, buildPath, version, _platform, arch) => {
    await copyRuntimeModules(buildPath);
    // Vite's Forge plugin excludes source assets from its package allowlist.
    await fs.cp(path.resolve('assets'), path.join(buildPath, 'assets'), { recursive: true });
    console.log(`[native] Forge rebuild target: Electron ${version}, ${arch}; force rebuild enabled`);
  } },
  publishers: [new PublisherGithub({ repository: { owner: 'Dheeraj-Manwani', name: 'kite' }, draft: true, generateReleaseNotes: true })],
  makers: [
    new MakerSquirrel({ name: 'kite', authors: 'Dheeraj Manwani', exe: 'Kite.exe', setupExe: 'KiteSetup.exe', setupIcon: path.resolve('assets/kite.ico'), loadingGif: path.resolve('assets/installer.gif'),
      ...(process.env.WINDOWS_CERTIFICATE_FILE ? { certificateFile: process.env.WINDOWS_CERTIFICATE_FILE, certificatePassword: process.env.WINDOWS_CERTIFICATE_PASSWORD } : {}),
    }),
    new MakerZIP({}, ['win32']),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
      // If you are familiar with Vite configuration, it will look really familiar.
      build: [
        {
          // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
          entry: 'src/main.ts',
          config: 'vite.main.config.ts',
          target: 'main',
        },
        { entry: 'src/main/background/executors/documentWorker.ts', config: 'vite.main.config.ts', target: 'main' },
        // Kite's brain (Phase 2): a utility process started by src/main/brain/host.ts.
        { entry: 'src/brain/brain.ts', config: 'vite.main.config.ts', target: 'main' },
        {
          entry: 'src/preload.ts',
          config: 'vite.preload.config.ts',
          target: 'preload',
        },
      ],
      renderer: [
        {
          name: 'main_window',
          config: 'vite.renderer.config.ts',
        },
      ],
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
