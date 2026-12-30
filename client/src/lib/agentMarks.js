/*
 * Copyright (c) Center for Computational Science, RIKEN All rights reserved.
 * See License in the project root for the license information.
 */
/*
 * The components to which the person draws the AI agent's attention (agentMessagePanel.vue).
 * component.vue frames them on the graph, so that the person sees what goes to the agent.
 */
import { reactive } from "vue";

export const agentMarks = reactive({ ids: [] });
