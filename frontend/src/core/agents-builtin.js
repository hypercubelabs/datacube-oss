// Descriptions of integrations and the local example displayed in agent creation.
import {phrase} from './i18n.js';
export const BUILTIN_MCPS=[
 {
  "name": "atlassian",
  "description": phrase("Jira and Confluence via Atlassian Rovo MCP. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-atlassian.svg"
 },
 {
  "name": "github",
  "description": phrase("GitHub via MCP. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-github.svg"
 },
 {
  "name": "gmail",
  "description": phrase("Gmail via API. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-gmail.svg"
 },
 {
  "name": "google_calendar",
  "description": phrase("Google Calendar via API. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-google_calendar.svg"
 },
 {
  "name": "google_drive",
  "description": phrase("Google Drive, Docs, Sheets and Slides via API. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-google_drive.svg"
 },
 {
  "name": "microsoft_365",
  "description": phrase("SharePoint, Outlook and Teams via Microsoft Graph. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-microsoft_365.svg"
 },
 {
  "name": "slack",
  "description": phrase("Slack via MCP. Check your organization’s sharing rules before connecting."),
  "beta": false,
  "location": "system.ai",
  "by": phrase("Datacube"),
  "img": "/assets/agents/mcp-slack.svg"
 },
 {
  "name": "Bakehouse Sales Starter Space",
  "description": phrase("Try a question about stock levels or sales using the bakery sample data."),
  "beta": false,
  "location": "",
  "by": "Local user",
  "svg": "space"
 }
];
export {CREATE_CARDS,GENIE_CHIPS} from './agent-create-options.js';
