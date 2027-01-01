import type { SettingList } from "./event-choices.ts";

// What Composio's catalog doesn't say about a service's events. Every service works without an entry (docs/specs/connectors.md#event-extras).

/**
 * A setting whose values can be read, by one free tool that only reads. `resource`: it is what a connection limited to one resource is limited to.
 * `field`: it is a field of the event's data instead, which has the name and not the ID. `given`: the settings of the event that the tool needs too.
 */
export type EventChoice = { label?: string; tool: string; input: Record<string, unknown>; list: string; id: string; name: string; resource?: true; field?: true; given?: string[] };

type ServiceExtras = {
  /** Only people inside the team write there, so its events come without the outside-text warning. */
  inTeam?: true;
  /** By setting, or by the path of a field. */
  choices?: Record<string, EventChoice>;
  /** By setting: the tool that lists its values, where its name doesn't say so. Null when the one that the name suggests is wrong. */
  lists?: Record<string, SettingList | null>;
  /** By event: where its data has the ID of the item that the event happens to only once, so a service that repeats itself starts one thread. */
  item?: Record<string, string>;
  /** Events whose ID would be taken for an item's, but is the store's or repeats. Each one makes its own task (docs/specs/connectors.md#the-item-of-an-event). */
  noItem?: string[];
  /** By event: a name for one whose own name misleads. */
  names?: Record<string, string>;
  /** By event: why Convoy doesn't offer it. */
  leftOut?: Record<string, string>;
};

const names = (tool: string, list: string, given?: string[]): EventChoice => ({ tool, input: { first: 250 }, list, id: "id", name: "name", field: true, ...(given && { given }) });
const addsWebhook = "It adds a webhook inside the Linear workspace. The event that Composio looks for on a timer doesn't.";

export const eventExtras: Record<string, ServiceExtras> = {
  linear: {
    inTeam: true,
    choices: {
      team_id: { label: "Team", tool: "LINEAR_LIST_LINEAR_TEAMS", input: { first: 250 }, list: "teams", id: "id", name: "name", resource: true },
      labels: names("LINEAR_LIST_LINEAR_LABELS", "labels"),
      state: names("LINEAR_LIST_LINEAR_STATES", "states", ["team_id"]),
      assignee: names("LINEAR_LIST_LINEAR_USERS", "users"),
      creator: names("LINEAR_LIST_LINEAR_USERS", "users"),
      project: names("LINEAR_LIST_LINEAR_PROJECTS", "projects"),
    },
    item: { LINEAR_PRIVATE_TEAM_ISSUE_CREATED: "id" },
    // Composio names them after private teams. They work for public ones too.
    names: {
      LINEAR_PRIVATE_TEAM_ISSUE_CREATED: "Issue created",
      LINEAR_PRIVATE_TEAM_ISSUE_PROPERTIES_UPDATED: "Issue updated",
      LINEAR_PRIVATE_TEAM_COMMENT_CREATED: "Comment created",
    },
    leftOut: { LINEAR_ISSUE_CREATED_TRIGGER: addsWebhook, LINEAR_ISSUE_UPDATED_TRIGGER: addsWebhook, LINEAR_COMMENT_EVENT_TRIGGER: addsWebhook },
  },
  one_drive: { inTeam: true, noItem: ["ONE_DRIVE_SHARING_PERMISSION_CHANGED_TRIGGER"], leftOut: { ONE_DRIVE_BASE_TRIGGER: "An internal leftover of Composio's, without a meaning of its own." } },
  airtable: { noItem: ["AIRTABLE_USER_PROFILE_CHANGED_TRIGGER"] },
  confluence: { inTeam: true },
  // Every envelope counts its recipients from 1.
  docusign: { noItem: ["DOCUSIGN_RECIPIENT_AUTORESPONDED", "DOCUSIGN_RECIPIENT_COMPLETED", "DOCUSIGN_RECIPIENT_DECLINED", "DOCUSIGN_RECIPIENT_DELIVERED", "DOCUSIGN_RECIPIENT_SENT"] },
  mailerlite: { noItem: ["MAILERLITE_CAMPAIGN_OPENED"] },
  microsoft_teams: { inTeam: true },
  notion: { inTeam: true },
  shopify: { noItem: ["SHOPIFY_SHOP_SETTINGS_UPDATED"] },
  slack: { inTeam: true },
  slackbot: { inTeam: true },
  todoist: { inTeam: true },
  // Trello calls a workspace an organization.
  trello: { inTeam: true, lists: { workspace_id: { tool: "TRELLO_GET_MEMBERS_ORGANIZATIONS_BY_ID_MEMBER", inputs: [{ name: "idMember", value: "me" }] } } },
  // The list has your own channels, and an event is about someone else's.
  youtube: { lists: { channel_id: null } },
  // A meeting that repeats keeps its ID, and its people keep theirs.
  zoom: { noItem: ["ZOOM_MEETING_RECORDING_CHANGED_TRIGGER", "ZOOM_NEW_MEETING_PARTICIPANT_TRIGGER", "ZOOM_NEW_WEBINAR_PARTICIPANT_TRIGGER"] },
};
