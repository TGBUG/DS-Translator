; Remove the current-user autostart entry when the app is uninstalled.
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "DS-Translator"
!macroend
