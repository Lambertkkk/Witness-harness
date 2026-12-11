; Witness installer shortcuts.
; electron-builder's stock shortcut creation silently no-ops for this
; project (both assisted /S and oneClick installs produced no .lnk, on
; two different configs), so create them deterministically here.
!macro customInstall
  CreateShortcut "$DESKTOP\Witness.lnk" "$INSTDIR\Witness.exe" "" "$INSTDIR\Witness.exe" 0 SW_SHOWNORMAL "" "Witness"
  CreateDirectory "$SMPROGRAMS"
  CreateShortcut "$SMPROGRAMS\Witness.lnk" "$INSTDIR\Witness.exe" "" "$INSTDIR\Witness.exe" 0 SW_SHOWNORMAL "" "Witness"
!macroend

!macro customUnInstall
  Delete "$DESKTOP\Witness.lnk"
  Delete "$SMPROGRAMS\Witness.lnk"
!macroend
