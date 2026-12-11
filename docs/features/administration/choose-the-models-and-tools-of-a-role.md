---
title: Choose the models and tools of a role
sidebar_position: 5
---

# Choose the models and tools of a role

The Agent works for a person only with the models and tools that one of the person's roles grants. This guide chooses them for a role, and says whether the Agent may use the web for its members. You need an account of type Admin and a role, which [Create a role](create-a-role.md) describes.

## Open the role's permissions

1. Open the admin area at `/admin` and select Roles and Access.
2. Hover the row of the role and select the icon whose tooltip reads Edit permissions. The dialog Setup Permissions opens on the role, which the selector at its top left names.
3. Open the tab Agents.

The tabs Agents and MCP servers begin with this explanation: "Choose what the members of this role may use in the agent. They may use the models and tools that one of their roles grants, and nothing else." The search box at the top of the dialog filters the agents, models, servers and tools by name.

## Choose the models

The section Models of the tab Agents lists each agent by name, and under it the models that the agent offers. For the built-in agent the models are the ones that the deployment names in `DEFAULT_MODEL` and `AGENT_MODELS`.

- Select All models to grant every model that the agent offers now and in the future. The individual choices are then switched off, because they are included.
- Select individual models to grant only those.

A role that grants no model of an agent does not let its members use that agent. A person whose roles grant no model gets a notice that their role does not allow the model when they ask a question.

## Let the Agent use the web

The section Web of the tab Agents has two checkboxes. "Agent may search the web (SEARCH_WEB)" lets the Agent search the web for the role's members, and "Agent may read pages from the web (FETCH_FROM_WEB)" lets it read pages from the web. Both are selected for a new role. A person may use the web when any one of their roles allows it.

## Choose the tools

The tab MCP servers lists the MCP servers that you know in your own workspace, such as the servers every user has by default. For each server you can select All tools, or select tools one by one.

A tool that no role grants is not offered to the Agent, and the FINOS Workspace refuses a call to it. The exceptions are the tools of a server that a person of type Admin or Developer added in their own account, and of a server that a backend the person can use declares: the person may use every tool of those servers without a role. If the tab says to add an MCP server to your own workspace to choose its tools here, the server has to be connected in your account before its tools appear in the list.

## Save

Select Save changes. Confirm Permission Changes lists, under Agents and plugins, how many models and tools you added and removed and which web tools you switched. Select Yes, Continue. A message says that the role permissions were updated. The change takes effect on the members' next question, because the agent asks the API what a person may use on every request.

The same dialog grants data on its tabs Apps, Connections and Prompt Library, as [Give a role access to data](give-a-role-access-to-data.md) describes, and widget plugins on its tab Widget plugins. One Save changes saves every tab.

## The default role

A new organization starts with a role named Agent User that grants All models of the default agent and All tools of the deployment's default MCP servers. Every new user receives it. To limit the Agent for an organization, either edit Agent User or remove it from the people who should have less, and grant the models and tools through other roles.

[Agent and MCP server](../../reference/configuration/agent.mdx) lists the settings that decide which models exist. A person may use the models that any one of their roles grants, and nothing else. A person may use the tools that any one of their roles grants, and the tools of the servers that they added themselves or that a backend they can use declares.
