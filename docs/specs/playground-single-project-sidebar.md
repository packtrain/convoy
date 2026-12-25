# Single-project sidebar playground (OS-1755)

The sidebar header shows the Convoy logo and collapse button. When hidden,
the sidebar reopens from the page header.

The footer shows the profile name above the active project. Its menu opens
upward with a static profile header. The avatar sits 10 px from the left edge
and the gear sits 16 px from the right. Only the gear is a menu item in that header.
Projects follow organization settings without a divider. The active project
has a checkmark. Other organizations have project submenus. Each list ends
with its create action. Log out comes last. Project notifications stay
in the footer. The menu omits Watch Tower and organization notifications.

Profile settings sits above Help & resources. The header gear opens General.
Each item opens a mock page under Profile settings.

- Preferences includes General, Appearance and Notifications.
- Agent setup includes Agent preferences, CLI profiles and Environments.
- Connections & development includes Connected accounts, API keys and Developer.

Help & resources opens a submenu directly above Log out in the profile menu.
Getting started and Keyboard shortcuts open mock pages. A divider separates
them from Documentation, Send feedback and What's new, which open in new tabs.

Switching projects keeps the current page unless it belongs to a pinned list.
In that case the new project opens at Inbox. This mockup uses local state
and adds no CLI commands.
