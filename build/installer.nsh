; Section Eight Clean NSIS theme settings.
; Header/sidebar artwork is supplied through electron-builder's NSIS options.
!define MUI_BGCOLOR "#111318"
!define MUI_TEXTCOLOR "#E8EBEF"
!define MUI_WELCOMEPAGE_TITLE "SECTION EIGHT CLEAN"
!define MUI_WELCOMEPAGE_TEXT "Очистка системы и управление хранилищем в едином интерфейсе."
!define MUI_FINISHPAGE_TITLE "Установка завершена"
!define MUI_FINISHPAGE_TEXT "Section Eight Clean готов к работе."

!macro customHeader
  BrandingText "SECTION EIGHT CLEAN"
!macroend

