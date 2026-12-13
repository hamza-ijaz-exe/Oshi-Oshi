#!/usr/bin/env bash
# Emulator smoke test: install the debug APK on a clean device, launch it and
# fail the job if the process dies or any OshiOshi/AndroidRuntime error appears.
set -u

APK="android/app/build/outputs/apk/debug/app-debug.apk"
PKG="com.oshioshi.app"
LOG=/tmp/full-logcat.txt

echo "== installing =="
adb install -r "$APK" || { echo "::error::adb install failed"; exit 1; }

echo "== launching =="
adb logcat -c || true
adb shell am start -n "$PKG/.MainActivity" || { echo "::error::am start failed"; exit 1; }
sleep 15

echo "== process check =="
PID="$(adb shell pidof -s "$PKG" 2>/dev/null | tr -d '\r' || true)"
if [ -z "$PID" ]; then
  PID="$(adb shell ps -A 2>/dev/null | grep "$PKG" | awk '{print $2}' | head -n 1 | tr -d '\r' || true)"
fi
echo "pid=${PID:-DEAD}"

echo "== logcat (filtered) =="
adb logcat -d -v time > "$LOG" 2>/dev/null || true
grep -E "AndroidRuntime|OshiOshi" "$LOG" | tail -n 150 || true

FAIL=0
if [ -z "$PID" ]; then
  echo "::error::The app process died on launch (immediate crash)."
  FAIL=1
fi
if grep -q "FATAL EXCEPTION" "$LOG" 2>/dev/null; then
  echo "::error::Uncaught exception during launch."
  FAIL=1
fi
if grep -q "E/OshiOshi" "$LOG" 2>/dev/null; then
  echo "::error::OshiOshi logged a startup error (see logcat above)."
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  exit 1
fi
echo "NO_CRASH - app stayed alive"
