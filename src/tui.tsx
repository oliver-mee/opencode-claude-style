/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { readOptions } from "./config"
import { HomeChrome } from "./home"
import { startPacing } from "./pacing"
import { claimModeLine, PromptChrome, Status } from "./prompt"
import { SuggestionWatcher } from "./suggest"
import { installTheme } from "./theme"
import { ExpandKey } from "./transcript"
import { LimitsCommand, UsageFooter } from "./usage"

export default Plugin.define({
  id: "opencode-claude-style",
  setup(context) {
    const options = readOptions(context.options)
    installTheme({ activate: options.activateTheme })
    if (options.sessionStatus) installTheme({ activate: false, opaque: true })

    const claims: Array<() => void> = []
    if (options.banner || options.prompt || options.statusLine) {
      // Start from the home footer because the logo and prompt have no slots.
      claims.push(context.ui.slot({ replace: "home.footer", render: () => <HomeChrome context={context} options={options} /> }))
    }
    if (options.prompt) {
      claims.push(
        context.ui.slot({ prepend: "prompt.footer", render: (input) => <PromptChrome context={context} options={options} input={input} /> }),
        claimModeLine(context, options.layout.footerInset, options.spinner),
      )
    }
    if (options.transcript) {
      claims.push(startPacing(context), context.ui.slot({ append: "app", render: () => <ExpandKey context={context} /> }))
    }
    if (options.prompt && options.suggestions) {
      claims.push(context.ui.slot({ append: "app", render: () => <SuggestionWatcher context={context} /> }))
    }
    if (options.usage) {
      claims.push(
        context.ui.slot({ append: "prompt.footer", render: (input) => <UsageFooter context={context} input={input} compact={options.sessionStatus} /> }),
        context.ui.slot({ append: "app", render: () => <LimitsCommand context={context} /> }),
      )
    }
    if (options.prompt || options.spinner || options.transcript || options.statusLine) {
      claims.push(context.ui.slot({
        prepend: "session.composer.top",
        render: (input) => <Status context={context} options={options} sessionID={input.sessionID} />,
      }))
    }
    return () => {
      for (const release of claims) release()
    }
  },
})
