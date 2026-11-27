'use strict';

const { app, BrowserWindow, Menu, ipcMain, screen, clipboard, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const { execFile, execFileSync } = require('child_process');
const { autoUpdater } = require('electron-updater');

const APP_NAME = 'Section Eight Clean';
const DEV = !app.isPackaged;
const SHOT_ARG = process.argv.find((a) => a.startsWith('--shot'));

app.setName(APP_NAME);
app.setAppUserModelId('com.sectioneight.clean');

if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('lang', 'ru');
}

let elevationPending = false;
if (process.platform === 'win32' && DEV) {
  try {
    execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent()); if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 1 }'],
    { windowsHide: true, stdio: 'ignore', timeout: 8000 });
  } catch {
    const quotePowerShell = (value) => String(value).replace(/'/g, "''");
    const commandLine = process.argv.slice(1).map((value) => `"${String(value).replace(/"/g, '\\"')}"`).join(' ');
    const script = `Start-Process -FilePath '${quotePowerShell(process.execPath)}' -ArgumentList '${quotePowerShell(commandLine)}' -WorkingDirectory '${quotePowerShell(process.cwd())}' -Verb RunAs`;
    execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
    elevationPending = true;
    app.quit();
  }
}

const gotLock = !elevationPending && app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  let win = null;
  let cleaning = false;
  let resizeCtx = null;
  let updateCheckTimer = null;
  let updateAvailable = false;

  const isPortableBuild = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_DIR;
  const sendUpdateEvent = (update) => {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('update-event', update);
    }
  };

  if (app.isPackaged && !isPortableBuild) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.on('checking-for-update', () => sendUpdateEvent({ type: 'checking' }));
    autoUpdater.on('update-available', (info) => {
      updateAvailable = true;
      sendUpdateEvent({ type: 'available', version: info.version });
    });
    autoUpdater.on('update-not-available', () => {
      updateAvailable = false;
      sendUpdateEvent({ type: 'not-available' });
    });
    autoUpdater.on('download-progress', (progress) => {
      sendUpdateEvent({ type: 'progress', percent: progress.percent });
    });
    autoUpdater.on('update-downloaded', (info) => {
      sendUpdateEvent({ type: 'downloaded', version: info.version });
    });
    autoUpdater.on('error', (error) => {
      sendUpdateEvent({ type: 'error', message: error && error.message ? error.message : 'Не удалось проверить обновление' });
    });
  }

  /* ------------------------------------------------------------------ */
  /* helpers                                                             */
  /* ------------------------------------------------------------------ */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const tick = () => new Promise((r) => setImmediate(r));

  const fmtBytes = (n) => {
    n = Number(n) || 0;
    const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
    const digits = i === 0 ? 0 : n >= 100 ? 0 : n >= 10 ? 1 : 2;
    return `${n.toFixed(digits).replace('.', ',')} ${units[i]}`;
  };

  const isInside = (candidate, root) => {
    const a = path.resolve(candidate).toLowerCase();
    const b = path.resolve(root).toLowerCase();
    return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
  };

  const reasonOf = (err) => {
    const code = err && err.code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') return 'файл занят системой';
    if (code === 'ENOENT') return 'уже удалён';
    if (code === 'ENOTEMPTY') return 'папка не пуста';
    return (err && err.message) || 'неизвестная ошибка';
  };

  const runPowerShell = (script, timeout = 30000, extraEnv = {}) => new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...extraEnv } },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr && stderr.trim()) || err.message));
          return;
        }
        resolve(stdout.trim());
      },
    );
  });

  const TASKBAR_END_TASK_REGISTRY_PATH = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\TaskbarDeveloperSettings';
  const getWindowsBuildNumber = () => Number(os.release().split('.')[2]) || 0;
  const isTaskbarEndTaskSupported = () => process.platform === 'win32' && getWindowsBuildNumber() >= 22621;

  const readTaskbarEndTaskEnabled = async () => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$registryPath = '${TASKBAR_END_TASK_REGISTRY_PATH}'`,
      'if (-not (Test-Path -LiteralPath $registryPath)) { \'0\'; exit 0 }',
      '$registryKey = Get-Item -LiteralPath $registryPath',
      "if ($registryKey.GetValueNames() -notcontains 'TaskbarEndTask') { '0'; exit 0 }",
      "$kind = $registryKey.GetValueKind('TaskbarEndTask')",
      "if ($kind -eq [Microsoft.Win32.RegistryValueKind]::DWord -and [int]$registryKey.GetValue('TaskbarEndTask') -eq 1) { '1' } else { '0' }",
    ].join('\n');
    return (await runPowerShell(script, 8000)) === '1';
  };

  const getTaskbarEndTaskState = async () => {
    const supported = isTaskbarEndTaskSupported();
    if (!supported) return { supported: false, enabled: false };
    return { supported: true, enabled: await readTaskbarEndTaskEnabled() };
  };

  const setTaskbarEndTask = async (enabled) => {
    if (typeof enabled !== 'boolean') throw new Error('Некорректное значение параметра');
    if (!isTaskbarEndTaskSupported()) throw new Error('Эта настройка доступна в Windows 11 версии 22H2 или новее');

    const value = enabled ? 1 : 0;
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$registryPath = '${TASKBAR_END_TASK_REGISTRY_PATH}'`,
      '$null = New-Item -Path $registryPath -Force',
      `New-ItemProperty -LiteralPath $registryPath -Name 'TaskbarEndTask' -Value ${value} -PropertyType DWord -Force | Out-Null`,
    ].join('\n');
    await runPowerShell(script, 8000);

    const state = await getTaskbarEndTaskState();
    if (state.enabled !== enabled) throw new Error('Windows не подтвердила изменение параметра');
    return state;
  };

  const runExecutable = (executable, args, timeout = 30000) => new Promise((resolve, reject) => {
    execFile(executable, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr && stderr.trim()) || (stdout && stdout.trim()) || err.message));
        return;
      }
      resolve(String(stdout || '').trim());
    });
  });

  const isDirectory = async (targetPath) => {
    const stat = await fsp.stat(targetPath).catch(() => null);
    return !!stat && stat.isDirectory();
  };

  const getBrowserTargets = async (local, roaming) => {
    const cacheNames = ['Cache', 'Code Cache', 'GPUCache', 'DawnCache'];
    const definitions = [
      {
        id: 'browser-chrome',
        name: 'Google Chrome',
        mode: 'profiles',
        roots: ['Chrome', 'Chrome Beta', 'Chrome Dev', 'Chrome SxS'].map((channel) => path.join(local, 'Google', channel, 'User Data')),
      },
      {
        id: 'browser-edge',
        name: 'Microsoft Edge',
        mode: 'profiles',
        roots: ['Edge', 'Edge Beta', 'Edge Dev', 'Edge SxS'].map((channel) => path.join(local, 'Microsoft', channel, 'User Data')),
      },
      {
        id: 'browser-brave',
        name: 'Brave',
        mode: 'profiles',
        roots: ['Brave-Browser', 'Brave-Browser-Beta', 'Brave-Browser-Nightly'].map((channel) => path.join(local, 'BraveSoftware', channel, 'User Data')),
      },
      { id: 'browser-firefox', name: 'Mozilla Firefox', mode: 'firefox', roots: [path.join(local, 'Mozilla', 'Firefox', 'Profiles'), path.join(roaming, 'Mozilla', 'Firefox', 'Profiles')] },
      { id: 'browser-opera', name: 'Opera', mode: 'direct', roots: [path.join(roaming, 'Opera Software', 'Opera Stable'), path.join(local, 'Opera Software', 'Opera Stable')] },
      { id: 'browser-opera-gx', name: 'Opera GX', mode: 'direct', roots: [path.join(roaming, 'Opera Software', 'Opera GX Stable'), path.join(local, 'Opera Software', 'Opera GX Stable')] },
      { id: 'browser-vivaldi', name: 'Vivaldi', mode: 'profiles', roots: [path.join(local, 'Vivaldi', 'User Data')] },
      { id: 'browser-yandex', name: 'Яндекс Браузер', mode: 'profiles', roots: [path.join(local, 'Yandex', 'YandexBrowser', 'User Data')] },
      { id: 'browser-chromium', name: 'Chromium', mode: 'profiles', roots: [path.join(local, 'Chromium', 'User Data')] },
    ];

    const targets = [];
    for (const browser of definitions) {
      const cachePaths = new Set();
      for (const root of browser.roots) {
        if (browser.mode === 'firefox') {
          if (!await isDirectory(root)) continue;
          const profiles = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
          for (const profile of profiles) {
            if (!profile.isDirectory() || profile.isSymbolicLink()) continue;
            const cache = path.join(root, profile.name, 'cache2');
            if (await isDirectory(cache)) cachePaths.add(cache);
          }
          continue;
        }

        const profiles = browser.mode === 'direct'
          ? [{ name: '', isDirectory: () => true }]
          : await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
        for (const profile of profiles) {
          if (!profile.isDirectory() || (profile.isSymbolicLink && profile.isSymbolicLink())) continue;
          if (browser.mode === 'profiles' && !/^(Default|Profile \d+|Guest Profile)$/i.test(profile.name)) continue;
          const profilePath = profile.name ? path.join(root, profile.name) : root;
          for (const cacheName of cacheNames) {
            const cache = path.join(profilePath, cacheName);
            if (await isDirectory(cache)) cachePaths.add(cache);
          }
        }
      }

      if (cachePaths.size) {
        targets.push({
          id: browser.id,
          category: 'browsers',
          name: `${browser.name} — кэш`,
          short: browser.name.toUpperCase(),
          description: 'Только временный кэш выбранного браузера',
          display: `${cachePaths.size} папок кэша`,
          icon: 'browser',
          paths: [...cachePaths],
          warning: 'Удаляется только временный кэш. История, cookies, пароли, аккаунты и закладки не затрагиваются.',
          warningType: 'info',
          defaultSelected: false,
        });
      }
    }
    return targets;
  };

  /* ------------------------------------------------------------------ */
  /* cleaning targets                                                    */
  /* ------------------------------------------------------------------ */

  const getTargets = async () => {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const windows = process.env.SystemRoot || 'C:\\Windows';
    const temp = process.env.TEMP || process.env.TMP || path.join(local, 'Temp');
    const windowsTemp = path.join(windows, 'Temp');
    const personalFolders = [
      { id: 'user-downloads', name: 'Загрузки', key: 'downloads', icon: 'download' },
      { id: 'user-music', name: 'Музыка', key: 'music', icon: 'music' },
      { id: 'user-pictures', name: 'Изображения', key: 'pictures', icon: 'image' },
      { id: 'user-videos', name: 'Видео', key: 'videos', icon: 'video' },
    ];
    const targets = [
      {
        id: 'temp',
        category: 'windows',
        name: 'Временные файлы',
        short: 'TEMP',
        description: 'Кэш приложений, установщиков и временные файлы системы',
        display: '%TEMP%',
        icon: 'wind',
        path: temp,
      },
      {
        id: 'windows-temp',
        category: 'windows',
        name: 'Системные TEMP-файлы',
        short: 'SYS TEMP',
        description: 'Временные файлы Windows; занятые системой будут пропущены',
        display: '%SystemRoot%\\Temp',
        icon: 'wind',
        path: windowsTemp,
        warning: 'Удаляются только временные файлы. Часть из них может использоваться Windows.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'prefetch',
        category: 'advanced',
        name: 'Prefetch',
        short: 'PREFETCH',
        description: 'Кэш запуска приложений Windows; пересоздаётся автоматически',
        display: '%SystemRoot%\\Prefetch',
        icon: 'cpu',
        path: path.join(windows, 'Prefetch'),
        warning: 'Первый запуск некоторых приложений после очистки может быть медленнее.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'd3d',
        category: 'graphics',
        name: 'D3D Shader Cache',
        short: 'D3D',
        description: 'Кэш шейдеров Direct3D — безопасно пересоздаётся системой',
        display: '%LOCALAPPDATA%\\D3DSCache',
        icon: 'cpu',
        path: path.join(local, 'D3DSCache'),
        warning: 'Шейдеры пересоздаются автоматически; первый запуск игр после очистки может сопровождаться компиляцией и подтормаживанием.',
        warningType: 'info',
        defaultSelected: false,
      },
      {
        id: 'nvidia-cache',
        category: 'graphics',
        name: 'Кэш шейдеров NVIDIA',
        short: 'NVIDIA',
        description: 'Временные GLCache и DXCache драйвера NVIDIA',
        display: '%LOCALAPPDATA%\\NVIDIA\\GLCache · DXCache',
        icon: 'cpu',
        paths: [path.join(local, 'NVIDIA', 'GLCache'), path.join(local, 'NVIDIA', 'DXCache'), path.join(local, 'NVIDIA Corporation', 'NV_Cache')],
        warning: 'Драйвер пересоздаст кэш шейдеров; первые запуски игр могут быть медленнее.',
        warningType: 'info',
        defaultSelected: false,
      },
      {
        id: 'crashdumps',
        category: 'advanced',
        name: 'Crash Dumps',
        short: 'DUMP',
        description: 'Дампы аварийных завершений приложений',
        display: '%LOCALAPPDATA%\\CrashDumps',
        icon: 'file-x',
        path: path.join(local, 'CrashDumps'),
        warning: 'Дампы помогают диагностировать сбои. Удаление лишит вас этих файлов для последующего анализа.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'error-reports',
        category: 'advanced',
        name: 'Отчёты об ошибках Windows',
        short: 'WER',
        description: 'Сохранённые отчёты об авариях приложений и Windows',
        display: '%ProgramData%\\Microsoft\\Windows\\WER',
        icon: 'file-x',
        paths: [
          path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
          path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
          path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
          path.join(local, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
        ],
        warning: 'Отчёты могут понадобиться для диагностики уже произошедших сбоев.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'thumbnail-cache',
        category: 'windows',
        name: 'Кэш эскизов и значков',
        short: 'THUMBS',
        description: 'Миниатюры и значки Проводника; будут созданы заново',
        display: '%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer',
        icon: 'image',
        path: path.join(local, 'Microsoft', 'Windows', 'Explorer'),
        pattern: /^(?:thumbcache.*|iconcache.*)\.db$/i,
      },
      {
        id: 'windows-update-cache',
        category: 'advanced',
        name: 'Кэш обновлений Windows',
        short: 'UPDATE',
        description: 'Загруженные установочные файлы обновлений (не установленные обновления)',
        display: '%SystemRoot%\\SoftwareDistribution\\Download',
        icon: 'database',
        path: path.join(windows, 'SoftwareDistribution', 'Download'),
        kind: 'windows-update-cache',
        warning: 'Windows может повторно скачать очищенные файлы. Установленные обновления и история обновлений не удаляются.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'event-logs',
        category: 'advanced',
        name: 'Журналы событий Windows',
        short: 'EVENT LOG',
        description: 'Очистка каналов журналов Application, System, Security и других',
        display: '%SystemRoot%\\System32\\winevt\\Logs',
        icon: 'database',
        path: path.join(windows, 'System32', 'winevt', 'Logs'),
        kind: 'event-logs',
        warning: 'Журналы будут очищены и больше не помогут восстановить историю сбоев или аудита.',
        warningType: 'danger',
        defaultSelected: false,
      },
      {
        id: 'component-cleanup',
        category: 'advanced',
        name: 'Компоненты Windows (DISM)',
        short: 'WINSXS',
        description: 'Официальная очистка устаревших компонентов через DISM',
        display: 'DISM /Online /Cleanup-Image /StartComponentCleanup',
        icon: 'database',
        path: path.join(windows, 'WinSxS'),
        kind: 'dism-cleanup',
        warning: 'Очистка может занять несколько минут. DISM сам выбирает безопасные для удаления компоненты.',
        warningType: 'warning',
        defaultSelected: false,
      },
      {
        id: 'recycle-bin',
        category: 'personal',
        name: 'Корзина',
        short: 'BIN',
        description: 'Удалённые пользователем файлы на подключённых дисках',
        display: 'Корзина текущего пользователя · все диски',
        icon: 'trash',
        kind: 'recycle-bin',
        warning: 'Файлы будут удалены без возможности восстановления. Перед продолжением проверьте содержимое Корзины.',
        warningType: 'danger',
        defaultSelected: false,
      },
    ];
    targets.push({
      id: 'delivery-optimization',
      category: 'windows',
      name: 'Кэш оптимизации доставки',
      short: 'DELIVERY',
      description: 'Кэш загруженных обновлений Windows и приложений Microsoft',
      display: '%SystemRoot%\\ServiceProfiles\\NetworkService\\AppData\\Local\\Microsoft\\Windows\\DeliveryOptimization\\Cache',
      icon: 'download',
      kind: 'delivery-optimization',
      warning: 'Windows сможет скачать удалённые части снова. Закончите текущие загрузки обновлений перед очисткой; закреплённые файлы команда сохранит.',
      warningType: 'warning',
      defaultSelected: false,
    });
    const storeResetPath = path.join(windows, 'System32', 'wsreset.exe');
    if (await fsp.stat(storeResetPath).then((stat) => stat.isFile()).catch(() => false)) {
      targets.push({
        id: 'store-cache',
        category: 'windows',
        name: 'Кэш Microsoft Store',
        short: 'STORE',
        description: 'Сбрасывает временный кэш Store штатной командой Windows',
        display: 'wsreset.exe',
        icon: 'database',
        kind: 'store-cache',
        warning: 'Windows сбросит только кэш Store и может автоматически открыть Microsoft Store после очистки.',
        warningType: 'info',
        defaultSelected: false,
      });
    }
    for (const folder of personalFolders) {
      let targetPath;
      try { targetPath = app.getPath(folder.key); } catch { targetPath = path.join(os.homedir(), folder.name); }
      targets.push({
        id: folder.id,
        category: 'personal',
        name: `Папка «${folder.name}»`,
        short: folder.name.toUpperCase(),
        description: 'Перемещает содержимое в Корзину — файлы можно восстановить оттуда',
        display: targetPath,
        icon: folder.icon,
        path: targetPath,
        kind: 'trash-files',
        warning: 'Все файлы внутри выбранной папки будут перемещены в Корзину.',
        warningType: 'warning',
        defaultSelected: false,
      });
    }
    return [...targets, ...await getBrowserTargets(local, roaming)];
  };

  /* ------------------------------------------------------------------ */
  /* drives                                                              */
  /* ------------------------------------------------------------------ */

  const getDrives = async () => {
    if (process.platform !== 'win32') return [];
    const script = [
      'Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=2 OR DriveType=3"',
      '| Select-Object DeviceID,DriveType,FileSystem,FreeSpace,Size,VolumeName',
      '| ConvertTo-Json -Compress',
    ].join(' ');
    const result = JSON.parse(await runPowerShell(script, 15000) || 'null');
    const records = Array.isArray(result) ? result : result ? [result] : [];
    const systemDrive = path.parse(process.env.SystemRoot || 'C:\\Windows').root.replace(/[:\\]/g, '');
    return records.map((drive) => {
      const letter = String(drive.DeviceID || '').replace(':', '');
      const type = Number(drive.DriveType) || 0;
      const free = Number(drive.FreeSpace) || 0;
      const total = Number(drive.Size) || 0;
      if (!letter || total === 0) return null;
      const used = total - free;
      return {
        letter,
        label: drive.VolumeName || null,
        fs: drive.FileSystem || '',
        total,
        free,
        used,
        percent: (used / total) * 100,
        removable: type === 2,
        system: letter.toUpperCase() === systemDrive.toUpperCase(),
      };
    }).filter(Boolean);
  };

  let windowsUsagePromise = null;
  const getWindowsUsage = async () => {
    if (!windowsUsagePromise) {
      windowsUsagePromise = (async () => {
        const root = path.resolve(process.env.SystemRoot || 'C:\\Windows');
        const componentPaths = {
          system32: path.join(root, 'System32'),
          winsxs: path.join(root, 'WinSxS'),
          syswow64: path.join(root, 'SysWOW64'),
          installer: path.join(root, 'Installer'),
          drivers: path.join(root, 'System32', 'DriverStore'),
        };
        const componentBytes = Object.fromEntries(Object.keys(componentPaths).map((key) => [key, 0]));
        const componentSeen = Object.fromEntries(Object.keys(componentPaths).map((key) => [key, new Set()]));
        const directories = [root];
        const seen = new Set();
        let bytes = 0;
        let inaccessible = 0;
        const identity = (stat, fullPath) => {
          if (stat.ino !== 0n) return `${stat.dev}:${stat.ino}`;
          return path.resolve(fullPath).toLowerCase();
        };
        const walk = async () => {
          while (true) {
            const directory = directories.pop();
            if (!directory) return;
            let entries;
            try {
              entries = await fsp.readdir(directory, { withFileTypes: true });
            } catch {
              inaccessible += 1;
              continue;
            }
            const files = [];
            for (const entry of entries) {
              if (entry.isSymbolicLink()) continue;
              const fullPath = path.join(directory, entry.name);
              if (entry.isDirectory()) directories.push(fullPath);
              else if (entry.isFile()) files.push(fullPath);
            }
            for (let index = 0; index < files.length; index += 128) {
              const batch = files.slice(index, index + 128);
              await Promise.all(batch.map(async (fullPath) => {
                try {
                  const stat = await fsp.stat(fullPath, { bigint: true });
                  const id = identity(stat, fullPath);
                  if (!seen.has(id)) {
                    seen.add(id);
                    bytes += Number(stat.size);
                  }
                  for (const [key, componentPath] of Object.entries(componentPaths)) {
                    if (!isInside(fullPath, componentPath)) continue;
                    const ids = componentSeen[key];
                    if (!ids.has(id)) {
                      ids.add(id);
                      componentBytes[key] += Number(stat.size);
                    }
                  }
                } catch {
                  inaccessible += 1;
                }
              }));
            }
          }
        };
        if (!await isDirectory(root)) throw new Error(`Не найдена папка Windows: ${root}`);
        await Promise.all(Array.from({ length: 8 }, () => walk()));
        return {
          driveLetter: path.parse(root).root.replace(/[:\\]/g, ''),
          bytes,
          components: componentBytes,
          approximate: false,
          measurement: 'unique-file-lengths',
          inaccessible,
          partial: inaccessible > 0,
        };
      })();
    }
    try {
      return await windowsUsagePromise;
    } catch (err) {
      windowsUsagePromise = null;
      throw err;
    }
  };

  const getRecycleBinStats = async () => {
    const script = [
      '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
      '$count = 0; [long]$bytes = 0',
      'Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DriveType=2 OR DriveType=3" | ForEach-Object {',
      "$root = Join-Path (Join-Path ($_.DeviceID + '\\') '$Recycle.Bin') $sid",
      'if (Test-Path -LiteralPath $root) {',
      'Get-ChildItem -LiteralPath $root -Force -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object { $count++; $bytes += $_.Length }',
      '} }',
      '[PSCustomObject]@{ files = $count; bytes = $bytes } | ConvertTo-Json -Compress',
    ].join('; ');
    const result = JSON.parse(await runPowerShell(script, 60000) || '{}');
    return { files: Number(result.files) || 0, bytes: Number(result.bytes) || 0 };
  };

  /* ------------------------------------------------------------------ */
  /* scanning                                                            */
  /* ------------------------------------------------------------------ */

  const collectTargetFiles = async (target) => {
    const files = [];
    const directories = [];
    const roots = target.paths || (target.path ? [target.path] : []);
    let exists = false;
    let inaccessible = 0;
    const matches = (filePath) => !target.pattern || target.pattern.test(path.basename(filePath));

    for (const root of roots) {
      try {
        const stat = await fsp.lstat(root, { bigint: true });
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory()) {
          exists = true;
          directories.push(root);
        } else if (stat.isFile() && matches(root)) {
          exists = true;
          files.push({ path: root, size: Number(stat.size) });
        }
      } catch (err) {
        if (err.code !== 'ENOENT') inaccessible += 1;
      }
    }

    let cursor = 0;
    const walk = async () => {
      while (cursor < directories.length) {
        const directory = directories[cursor++];
        let entries;
        try {
          entries = await fsp.readdir(directory, { withFileTypes: true });
        } catch (err) {
          if (err.code !== 'ENOENT') inaccessible += 1;
          continue;
        }
        for (const entry of entries) {
          if (entry.isSymbolicLink()) continue;
          const fullPath = path.join(directory, entry.name);
          if (entry.isDirectory()) directories.push(fullPath);
          else if (entry.isFile() && matches(fullPath)) files.push({ path: fullPath, size: null });
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, walk));

    for (let index = 0; index < files.length; index += 128) {
      const batch = files.slice(index, index + 128);
      await Promise.all(batch.map(async (file) => {
        if (file.size != null) return;
        try {
          file.size = Number((await fsp.stat(file.path, { bigint: true })).size);
        } catch (err) {
          file.size = 0;
          if (err.code !== 'ENOENT') inaccessible += 1;
        }
      }));
    }
    return { files, directories, exists, inaccessible };
  };

  const scanTarget = async (target, includeEntries = false) => {
    try {
      if (target.kind === 'recycle-bin') {
        const stats = await getRecycleBinStats();
        return { id: target.id, exists: true, ...stats };
      }
      if (target.kind === 'dism-cleanup') {
        return { id: target.id, exists: true, files: 0, bytes: 0, operation: true, operationLabel: 'DISM' };
      }
      if (target.kind === 'delivery-optimization') {
        return { id: target.id, exists: true, files: 0, bytes: 0, operation: true, operationLabel: 'DO' };
      }
      if (target.kind === 'store-cache') {
        return { id: target.id, exists: true, files: 0, bytes: 0, operation: true, operationLabel: 'STORE' };
      }
      const collected = await collectTargetFiles(target);
      const result = {
        id: target.id,
        exists: collected.exists,
        files: collected.files.length,
        bytes: collected.files.reduce((total, file) => total + file.size, 0),
        partial: collected.inaccessible > 0,
      };
      if (includeEntries) result.entries = collected;
      return result;
    } catch (err) {
      return { id: target.id, exists: false, files: 0, bytes: 0, error: err.message };
    }
  };

  const scanAll = async () => {
    const targets = await getTargets();
    const results = await Promise.all(targets.map(scanTarget));
    return results;
  };

  /* ------------------------------------------------------------------ */
  /* cleaning                                                            */
  /* ------------------------------------------------------------------ */

  const sendEvent = (evt) => {
    if (win && win.webContents) win.webContents.send('clean-event', evt);
  };

  const log = (level, text) => {
    sendEvent({ type: 'log', lines: [{ level, text, t: Date.now() }] });
  };

  const cleanTargets = async (ids) => {
    if (cleaning) return { ok: false, error: 'Очистка уже выполняется' };
    const availableTargets = await getTargets();
    const targets = availableTargets.filter((target) => ids.includes(target.id));
    if (!targets.length || targets.length !== new Set(ids).size) {
      return { ok: false, error: 'Выбрана неизвестная категория очистки' };
    }

    cleaning = true;
    const startTime = Date.now();
    const summary = { deleted: 0, movedToRecycle: 0, freed: 0, skipped: 0, errors: 0, dirsRemoved: 0, operations: 0, elapsed: 0 };
    try {
      log('info', 'Section Eight Clean · очистка запущена');
      log('info', `Выбрано целей: ${targets.length}`);

      const scanResults = await Promise.all(targets.map((target) => scanTarget(target, true)));
      const statsById = new Map(scanResults.map((result) => [result.id, result]));
      const totalBytes = scanResults.reduce((total, result) => total + (result.bytes || 0), 0);
      let processedBytes = 0;

      const updateProgress = (force = false) => {
        const percent = totalBytes > 0 ? Math.min(100, (processedBytes / totalBytes) * 100) : (force ? 100 : 0);
        sendEvent({
          type: 'progress',
          percent,
          deleted: summary.deleted,
          freed: summary.freed,
          skipped: summary.skipped,
        });
      };

      for (const target of targets) {
        sendEvent({ type: 'phase', phase: 'clean', label: `Очистка: ${target.name}` });
        log('info', `──────── ${target.name} ────────`);
        const scan = statsById.get(target.id);

        if (target.kind === 'recycle-bin') {
          if (!scan || scan.error) {
            summary.errors++;
            summary.skipped++;
            log('warn', `Не удалось проверить Корзину: ${scan && scan.error || 'ошибка сканирования'}`);
          } else if (!scan.files) {
            log('info', 'Корзина пуста');
          } else {
            try {
              await runPowerShell('Clear-RecycleBin -Force -Confirm:$false -ErrorAction Stop; if (-not $?) { exit 1 }', 60000);
              summary.deleted += scan.files;
              summary.freed += scan.bytes;
              processedBytes += scan.bytes;
              log('ok', `Корзина очищена · обработано ${scan.files} файлов · освобождено ${fmtBytes(scan.bytes)}`);
            } catch (err) {
              summary.errors++;
              summary.skipped += scan.files;
              log('warn', `Не удалось очистить Корзину: ${reasonOf(err)}`);
            }
          }
          updateProgress();
          continue;
        }

        if (target.kind === 'delivery-optimization') {
          try {
            await runPowerShell('try { Import-Module DeliveryOptimization -ErrorAction Stop; Delete-DeliveryOptimizationCache -Force -ErrorAction Stop } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }', 120000);
            summary.operations += 1;
            log('ok', 'Кэш оптимизации доставки очищен штатной командой Windows; закреплённые файлы сохранены.');
          } catch (err) {
            summary.errors += 1;
            summary.skipped += 1;
            log('warn', `Не удалось очистить кэш оптимизации доставки: ${reasonOf(err)}`);
          }
          updateProgress();
          continue;
        }

        if (target.kind === 'store-cache') {
          try {
            const wsreset = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wsreset.exe');
            await runExecutable(wsreset, [], 120000);
            summary.operations += 1;
            log('ok', 'Кэш Microsoft Store сброшен штатной командой Windows.');
          } catch (err) {
            summary.errors += 1;
            summary.skipped += 1;
            log('warn', `Не удалось сбросить кэш Microsoft Store: ${reasonOf(err)}`);
          }
          updateProgress();
          continue;
        }

        if (target.kind === 'dism-cleanup') {
          try {
            const dism = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'Dism.exe');
            await runExecutable(dism, ['/Online', '/Cleanup-Image', '/StartComponentCleanup'], 20 * 60 * 1000);
            summary.operations += 1;
            log('ok', 'DISM завершил очистку устаревших компонентов Windows.');
          } catch (err) {
            summary.errors += 1;
            summary.skipped += 1;
            log('warn', `DISM не выполнил очистку: ${reasonOf(err)}`);
          }
          updateProgress();
          continue;
        }

        if (target.kind === 'event-logs') {
          try {
            const channels = (await runExecutable('wevtutil.exe', ['el'], 30000))
              .split(/\r?\n/).map((name) => name.trim()).filter(Boolean);
            let completed = 0;
            for (let index = 0; index < channels.length; index += 4) {
              const batch = channels.slice(index, index + 4);
              const results = await Promise.all(batch.map(async (channel) => {
                try {
                  await runExecutable('wevtutil.exe', ['cl', channel], 20000);
                  return { channel, ok: true };
                } catch (err) {
                  return { channel, ok: false, error: reasonOf(err) };
                }
              }));
              for (const result of results) {
                if (result.ok) {
                  completed += 1;
                  summary.operations += 1;
                } else {
                  summary.errors += 1;
                  summary.skipped += 1;
                  log('skip', `журнал ${result.channel} не очищен — ${result.error}`);
                }
              }
              sendEvent({ type: 'progress', percent: channels.length ? (completed / channels.length) * 100 : 100,
                deleted: summary.deleted, freed: summary.freed, skipped: summary.skipped });
            }
            log('ok', `Очищено каналов журналов событий: ${completed} из ${channels.length}. Размер файлов журналов сохраняется Windows.`);
          } catch (err) {
            summary.errors += 1;
            summary.skipped += 1;
            log('warn', `Не удалось получить список журналов событий: ${reasonOf(err)}`);
          }
          processedBytes += scan && scan.bytes || 0;
          updateProgress();
          continue;
        }

        const targetPaths = target.paths || (target.path ? [target.path] : []);
        let targetDeleted = 0;
        let targetFreed = 0;
        let targetSkipped = 0;
        if (!targetPaths.length) {
          summary.errors++;
          summary.skipped++;
          log('warn', 'Для категории не найдено папок очистки');
          continue;
        }

        const collected = scan && scan.entries || await collectTargetFiles(target);
        const rootSet = new Set(targetPaths.map((root) => path.resolve(root).toLowerCase()));
        if (!collected.exists) log('info', 'Папки кэша не найдены — очистка не требуется');
        if (collected.inaccessible) {
          summary.errors += collected.inaccessible;
          targetSkipped += collected.inaccessible;
          summary.skipped += collected.inaccessible;
        }
        const files = collected.files;
        for (let index = 0; index < files.length; index += 24) {
          const batch = files.slice(index, index + 24);
          const results = await Promise.all(batch.map(async (file) => {
            try {
              if (target.kind === 'trash-files') await shell.trashItem(file.path);
              else await fsp.unlink(file.path);
              return { file, ok: true };
            } catch (err) {
              return { file, ok: false, error: reasonOf(err) };
            }
          }));
          for (const result of results) {
            const relative = result.file.path;
            const size = result.file.size || 0;
            if (result.ok) {
              summary.deleted += 1;
              targetDeleted += 1;
              if (target.kind === 'trash-files') {
                summary.movedToRecycle += 1;
              } else {
                summary.freed += size;
                targetFreed += size;
              }
              processedBytes += size;
              if (!target.kind || target.kind !== 'trash-files') {
                if (targetDeleted <= 3 || targetDeleted % 25 === 0) log('ok', `удалён  ${relative}  ${fmtBytes(size)}`);
              } else if (targetDeleted <= 3 || targetDeleted % 25 === 0) {
                log('ok', `перемещён в Корзину  ${relative}`);
              }
            } else {
              summary.errors += 1;
              summary.skipped += 1;
              targetSkipped += 1;
              log('skip', `пропущен  ${relative} — ${result.error}`);
            }
          }
          updateProgress();
        }

        const dirs = collected.directories.slice().sort((a, b) => b.length - a.length);
        for (const dir of dirs) {
          if (rootSet.has(path.resolve(dir).toLowerCase())) continue;
          try {
            await fsp.rmdir(dir);
            summary.dirsRemoved += 1;
          } catch (err) {
            if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) {
              summary.errors += 1;
              log('skip', `не удалось удалить пустую папку ${dir} — ${reasonOf(err)}`);
            }
          }
        }
        log('info', `ИТОГ  ${target.name}: удалено ${targetDeleted} · освобождено ${fmtBytes(targetFreed)} · пропущено ${targetSkipped}`);
      }

      summary.elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      updateProgress(true);
      sendEvent({ type: 'phase', phase: 'finish', label: 'Завершение и проверка…' });
      log('head', '────────────────────────────────');
      log('info', `ГОТОВО за ${summary.elapsed} с · обработано ${summary.deleted} файлов · в Корзину ${summary.movedToRecycle} · освобождено ${fmtBytes(summary.freed)} · системных операций ${summary.operations}`);
      if (summary.skipped > 0) log('info', `Пропущено ${summary.skipped} объектов`);

      sendEvent({ type: 'done', summary });
      return { ok: true, summary };
    } catch (err) {
      log('warn', `Очистка прервана: ${reasonOf(err)}`);
      return { ok: false, error: reasonOf(err) };
    } finally {
      cleaning = false;
    }
  };

  /* ------------------------------------------------------------------ */
  /* window                                                              */
  /* ------------------------------------------------------------------ */

  const createWindow = () => {
    const { x, y, width: workWidth, height: workHeight } = screen.getPrimaryDisplay().workArea;
    const scale = Math.min(1, workWidth / 1470, workHeight / 980);
    const width = Math.round(1470 * scale);
    const height = Math.round(980 * scale);
    const minWidth = Math.min(860, width);
    const minHeight = Math.min(600, height);
    win = new BrowserWindow({
      x: Math.round(x + (workWidth - width) / 2),
      y: Math.round(y + (workHeight - height) / 2),
      width,
      height,
      minWidth,
      minHeight,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      icon: path.join(__dirname, 'assets', 'newlogo.ico'),
      hasShadow: true,
      resizable: true,
      show: false,
      opacity: 0,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    win.loadFile(path.join(__dirname, 'index.html'));

    win.once('ready-to-show', () => {
      win.show();
      const shownWindow = win;
      if (process.platform === 'win32' && shownWindow) {
        const started = Date.now();
        const duration = 360;
        const fade = () => {
          if (!shownWindow || shownWindow.isDestroyed()) return;
          const progress = Math.min(1, (Date.now() - started) / duration);
          shownWindow.setOpacity(1 - Math.pow(1 - progress, 3));
          if (progress < 1) setTimeout(fade, 16);
        };
        fade();
      } else if (shownWindow) {
        shownWindow.setOpacity(1);
      }
      if (DEV) win.webContents.openDevTools({ mode: 'detach' });
    });

    win.on('maximize', () => {
      win.webContents.send('window-state', { maximized: true });
    });
    win.on('unmaximize', () => {
      win.webContents.send('window-state', { maximized: false });
    });

    win.on('closed', () => { win = null; });
  };

  /* ------------------------------------------------------------------ */
  /* IPC                                                                 */
  /* ------------------------------------------------------------------ */

  ipcMain.handle('drives', async () => {
    return getDrives();
  });

  ipcMain.handle('targets', async () => {
    const targets = await getTargets();
    return targets.map(t => ({
      id: t.id,
      category: t.category || 'windows',
      name: t.name,
      short: t.short,
      description: t.description,
      display: t.display,
      icon: t.icon,
      kind: t.kind || null,
      warning: t.warning || null,
      warningType: t.warningType || null,
      defaultSelected: t.defaultSelected !== false,
    }));
  });

  ipcMain.handle('scan', async () => {
    return scanAll();
  });

  ipcMain.handle('windows-usage', async () => getWindowsUsage());

  ipcMain.handle('capture-transition-frame', async () => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return null;
    const frame = await win.webContents.capturePage();
    return frame.isEmpty() ? null : frame.toDataURL();
  });

  ipcMain.handle('taskbar-end-task-state', async () => getTaskbarEndTaskState());

  ipcMain.handle('set-taskbar-end-task', async (event, enabled) => setTaskbarEndTask(enabled));

  ipcMain.handle('clean', async (event, ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return { ok: false, error: 'Не выбрано ни одной категории' };
    return cleanTargets(ids);
  });

  ipcMain.handle('info', () => {
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
    };
  });

  ipcMain.handle('update-download', async () => {
    if (!app.isPackaged || isPortableBuild || !updateAvailable) return { ok: false };
    await autoUpdater.downloadUpdate();
    return { ok: true };
  });

  ipcMain.handle('update-install', () => {
    if (!app.isPackaged || isPortableBuild) return false;
    autoUpdater.quitAndInstall(false, true);
    return true;
  });

  ipcMain.handle('copy-text', (event, text) => {
    clipboard.writeText(text || '');
    return true;
  });

  ipcMain.handle('set-window-opacity', (event, value) => {
    const opacity = Math.max(0.65, Math.min(1, Number(value) || 1));
    if (win && !win.isDestroyed()) win.setOpacity(opacity);
    return opacity;
  });

  ipcMain.handle('set-wallpaper', async () => {
    if (process.platform !== 'win32') throw new Error('Установка обоев доступна только в Windows');
    const wallpaperSource = path.join(__dirname, 'assets', 'wallpaper.jpg');
    if (!fs.existsSync(wallpaperSource)) throw new Error('Файл обоев не найден');
    const wallpaperPath = path.join(app.getPath('userData'), 'wallpaper.jpg');
    await fsp.mkdir(path.dirname(wallpaperPath), { recursive: true });
    await fsp.copyFile(wallpaperSource, wallpaperPath);
    const script = [
      '$wallpaper = $env:S8_WALLPAPER_PATH',
      'if (-not (Test-Path -LiteralPath $wallpaper)) { throw "Файл обоев не найден" }',
      'Add-Type -TypeDefinition @"',
      'using System.Runtime.InteropServices;',
      'public static class S8Wallpaper {',
      '  [DllImport("user32.dll", SetLastError=true, CharSet=CharSet.Unicode)]',
      '  public static extern bool SystemParametersInfo(uint action, uint param, string value, uint flags);',
      '}',
      '"@',
      'if (-not [S8Wallpaper]::SystemParametersInfo(20, 0, $wallpaper, 3)) { throw "Windows не принял файл обоев" }',
    ].join('\n');
    await runPowerShell(script, 20000, { S8_WALLPAPER_PATH: wallpaperPath });
    return true;
  });

  ipcMain.handle('open-community', async (event, community) => {
    const urls = {
      discord: 'https://discord.gg/sectioneight',
      telegram: 'https://t.me/sectioneightcrew',
    };
    const url = urls[community];
    if (!url) throw new Error('Неизвестная ссылка сообщества');
    await shell.openExternal(url);
    return true;
  });

  ipcMain.on('window-close', () => { if (win) win.close(); });
  ipcMain.on('window-minimize', () => { if (win) win.minimize(); });
  ipcMain.on('window-toggle-maximize', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.on('resize-start', (event, dir) => {
    if (!win) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    resizeCtx = {
      dir,
      startX: cursor.x,
      startY: cursor.y,
      startBounds: { ...bounds },
    };
  });

  ipcMain.on('resize-move', () => {
    if (!win || !resizeCtx) return;
    const cursor = screen.getCursorScreenPoint();
    const dx = cursor.x - resizeCtx.startX;
    const dy = cursor.y - resizeCtx.startY;
    let { x, y, width, height } = resizeCtx.startBounds;
    const [minW, minH] = win.getMinimumSize();

    if (resizeCtx.dir.includes('e')) width = Math.max(minW, resizeCtx.startBounds.width + dx);
    if (resizeCtx.dir.includes('s')) height = Math.max(minH, resizeCtx.startBounds.height + dy);
    if (resizeCtx.dir.includes('w')) {
      const newWidth = Math.max(minW, resizeCtx.startBounds.width - dx);
      width = newWidth;
      x = resizeCtx.startBounds.x + (resizeCtx.startBounds.width - newWidth);
    }
    if (resizeCtx.dir.includes('n')) {
      const newHeight = Math.max(minH, resizeCtx.startBounds.height - dy);
      height = newHeight;
      y = resizeCtx.startBounds.y + (resizeCtx.startBounds.height - newHeight);
    }

    win.setBounds({ x, y, width, height });
  });

  ipcMain.on('resize-end', () => {
    resizeCtx = null;
  });

  /* ------------------------------------------------------------------ */
  /* app lifecycle                                                       */
  /* ------------------------------------------------------------------ */

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();

    if (app.isPackaged && !isPortableBuild) {
      const checkForUpdates = () => autoUpdater.checkForUpdates().catch(() => {});
      updateCheckTimer = setTimeout(checkForUpdates, 12000);
      setInterval(checkForUpdates, 6 * 60 * 60 * 1000);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}
