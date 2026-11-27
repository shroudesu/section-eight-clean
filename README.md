# Section Eight Clean

Приложение для очистки временных файлов и кэша, просмотра занятого места на дисках и настройки внешнего вида Windows.

## Установка

Скачайте `Section-Eight-Clean-Setup-<версия>.exe` из [последнего релиза](https://github.com/shroudesu/section-eight-clean/releases/latest) и запустите установщик. Для portable-сборки используйте `Section-Eight-Clean-<версия>.exe`.

Установленная версия проверяет GitHub Releases после запуска. Если доступна новая версия, приложение покажет сообщение; загрузка и перезапуск начинаются только после выбора пользователя. Автообновление работает для версии, установленной через NSIS. Portable-сборка обновляется вручную.

Версия 0.1.0 не содержит updater, поэтому её нужно один раз обновить вручную установщиком 0.1.1. Установщик пока не подписан Authenticode-сертификатом, и Windows может показать предупреждение о неизвестном издателе.

## Сборка из исходников

Требуются Node.js 20+ и npm.

```powershell
npm ci
npm start
npm run dist
```

## Выпуск обновления

Измените `version` в `package.json` и `package-lock.json`, отправьте тег `v<версия>` в GitHub. Workflow `.github/workflows/release.yml` соберёт Windows-установщик и portable-версию, затем прикрепит их вместе с метаданными обновления к GitHub Release.

```powershell
git tag v0.1.2
git push origin v0.1.2
```

Публикация использует встроенный `GITHUB_TOKEN`; токены и пароли не хранятся в исходниках.

## Технологии

- Electron
- electron-builder / NSIS
- electron-updater

## Лицензия

MIT. См. [LICENSE](LICENSE).
