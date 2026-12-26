# Inline forks playground

OS-3069 uses **Inline forks · Follow a fork** at
`/playground/inline-forks-path` as its design reference. The shipped behavior is
in [cli-thread-fork.md](cli-thread-fork.md#inline-forks).

Select **Fork inline** under an assistant reply to open a draft. The first
send creates a marker. The chevron and first question stay
on one line. Long questions end in an ellipsis.

The marker opens a light grey card under the source reply. On wide screens
a short connector leads to the inset card. On narrow screens the expanded
card spans the thread. Its top and bottom borders separate it from the
main conversation. The light theme uses a stronger fill on narrow screens.

The card shows the latest two messages in the standard thread layout.
**Show earlier messages** sits between two lines, centered as in the main
thread. Neither the marker nor the button shows a count. The card has its own
grey `ThreadComposer`. Later main messages stay visible and the main
composer stays at the bottom. Each composer keeps its own draft, including
after a failed send. Opening another fork collapses the previous one.

The playground simulates replies and ordinary fork destinations. Refresh
resets local data. OS-3069 covers live activity, unread markers and fork
permissions. This prototype needs no CLI command because it only explores
the web presentation of [thread forks](cli-thread-fork.md).
