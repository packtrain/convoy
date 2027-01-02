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
  /**
   * By the last word of a setting's name, such as "board": the form of the service's links to one, from the host on, with the ID as its group. Only forms that
   * can't mean another thing. Without one the setting takes a typed ID (docs/specs/connectors.md#links).
   */
  links?: Record<string, RegExp>;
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

const eventWithDetails = "Event created or updated, with all details";
const foundDocument = "Document matching a search created or updated";
const foundSpreadsheet = "New spreadsheet matching a search";
const sameAsCreated = "It says the same as \"New document created\", and every document would count twice.";

const documents = { document: /^docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([\w-]{25,})(?:[/?]|$)/ };
const presentations = { presentation: /^docs\.google\.com\/presentation\/(?:u\/\d+\/)?d\/([\w-]{25,})(?:[/?]|$)/ };
const spreadsheets = { spreadsheet: /^docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{25,})(?:[/?]|$)/ };
const files = { file: /^drive\.google\.com\/file\/(?:u\/\d+\/)?d\/([\w-]{25,})(?:[/?]|$)/, folder: /^drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]{25,})(?:[/?]|$)/ };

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
  asana: { links: { project: /^app\.asana\.com\/1\/\d+\/project\/(\d+)(?:[/?]|$)/ } },
  box: { links: { file: /^(?:[\w-]+\.)?app\.box\.com\/file\/(\d+)(?:[/?]|$)/, folder: /^(?:[\w-]+\.)?app\.box\.com\/folder\/(\d+)(?:[/?]|$)/ } },
  clickup: { links: { list: /^app\.clickup\.com\/\d+\/v\/li\/(\d+)(?:[/?]|$)/ } },
  confluence: { inTeam: true, links: { page: /^[\w-]+\.atlassian\.net\/wiki\/spaces\/[^/]+\/pages\/(\d+)(?:[/?]|$)/ }, names: { CONFLUENCE_NEW_CQL_CONTENT_MATCH_TRIGGER: "New content matching a search" } },
  // Every envelope counts its recipients from 1.
  docusign: { noItem: ["DOCUSIGN_RECIPIENT_AUTORESPONDED", "DOCUSIGN_RECIPIENT_COMPLETED", "DOCUSIGN_RECIPIENT_DECLINED", "DOCUSIGN_RECIPIENT_DELIVERED", "DOCUSIGN_RECIPIENT_SENT"] },
  googlecalendar: { names: { GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_SYNC_TRIGGER: eventWithDetails } },
  googledocs: { links: documents, names: { GOOGLEDOCS_DOCUMENT_SEARCH_UPDATE_TRIGGER: foundDocument }, leftOut: { GOOGLEDOCS_PAGE_ADDED_TRIGGER: sameAsCreated } },
  googledrive: { links: files },
  googleslides: { links: presentations },
  googlesheets: { links: spreadsheets, names: { GOOGLESHEETS_SPREADSHEET_SEARCH_MATCH_TRIGGER: foundSpreadsheet } },
  // Google's services in one sign-in, with the same events.
  googlesuper: {
    links: { ...documents, ...files, ...presentations, ...spreadsheets },
    names: {
      GOOGLESUPER_GOOGLE_CALENDAR_EVENT_SYNC_TRIGGER: eventWithDetails,
      GOOGLESUPER_DOCUMENT_SEARCH_UPDATE_TRIGGER: foundDocument,
      GOOGLESUPER_SPREADSHEET_SEARCH_MATCH_TRIGGER: foundSpreadsheet,
    },
    leftOut: { GOOGLESUPER_PAGE_ADDED_TRIGGER: sameAsCreated },
  },
  jira: { links: { board: /^[\w-]+\.atlassian\.net\/jira\/software\/(?:c\/)?projects\/[^/]+\/boards\/(\d+)(?:[/?]|$)/ } },
  // Its own names are its webhooks' ("subscribe", "profile").
  mailchimp: {
    names: {
      MAILCHIMP_CAMPAIGN_TRIGGER: "Campaign sent or changed",
      MAILCHIMP_PROFILE_UPDATE_TRIGGER: "Contact updated",
      MAILCHIMP_SUBSCRIBE_TRIGGER: "Contact subscribed",
      MAILCHIMP_UNSUBSCRIBE_TRIGGER: "Contact unsubscribed",
    },
  },
  mailerlite: { noItem: ["MAILERLITE_CAMPAIGN_OPENED"] },
  microsoft_teams: { inTeam: true },
  monday: { links: { board: /^[\w-]+\.monday\.com\/boards\/(\d+)(?:[/?]|$)/ } },
  notion: { inTeam: true },
  outlook: { names: { OUTLOOK_EVENT_CHANGE_TRIGGER: "Calendar event created, updated or deleted" } },
  shopify: { noItem: ["SHOPIFY_SHOP_SETTINGS_UPDATED"] },
  slack: { inTeam: true },
  slackbot: { inTeam: true },
  stripe: { names: { STRIPE_INVOICEITEM_CREATED: "Invoice item created" } },
  todoist: { inTeam: true },
  // Trello calls a workspace an organization.
  trello: { inTeam: true, links: { board: /^trello\.com\/b\/(\w{8})(?:[/?]|$)/ }, lists: { workspace_id: { tool: "TRELLO_GET_MEMBERS_ORGANIZATIONS_BY_ID_MEMBER", inputs: [{ name: "idMember", value: "me" }] } } },
  // The list has your own channels, and an event is about someone else's.
  youtube: { lists: { channel_id: null }, links: { channel: /^(?:www\.)?youtube\.com\/channel\/(UC[\w-]{22})(?:[/?]|$)/, playlist: /^(?:www\.)?youtube\.com\/playlist\?list=([\w-]+)(?:&|$)/ } },
  // A meeting that repeats keeps its ID, and its people keep theirs.
  zoom: { noItem: ["ZOOM_MEETING_RECORDING_CHANGED_TRIGGER", "ZOOM_NEW_MEETING_PARTICIPANT_TRIGGER", "ZOOM_NEW_WEBINAR_PARTICIPANT_TRIGGER"] },
};
