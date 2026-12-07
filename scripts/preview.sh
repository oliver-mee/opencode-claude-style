#!/bin/sh
# Launch OpenCode with the Claude Code look, without editing your OpenCode config.
#
# OPENCODE_CLI_CONFIG_CONTENT is merged over your cli.json, so your providers,
# logins, and keybinds all still apply. Extra args go to opencode.
# "-opencode.prompt.footer" turns off OpenCode's built-in footer, which the
# plugin's usage line replaces.
# (The plugin does copy its theme into ~/.config/opencode/themes/ when it loads.)
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGIN=$(printf '"%s"' "$ROOT")
THEME=claude-code
if [ "${OPENCODE_CLAUDE_STYLE_STATUSLINE:-}" = 1 ]; then
  PLUGIN=$(printf '{"package":"%s","options":{"sessionStatus":true}}' "$ROOT")
  THEME=claude-code-session
fi

OPENCODE_CLI_CONFIG_CONTENT=$(printf '{"theme":{"name":"%s"},"plugins":[%s,"-opencode.prompt.footer"]}' "$THEME" "$PLUGIN") \
  exec "${OPENCODE_BIN:-opencode}" "$@"
