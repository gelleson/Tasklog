import * as v from 'valibot';
import { diagramPlanSchema, type DiagramPrompt } from '../../spec/diagrams/ai-plan.ts';

const flowExample =
  '{"title":"Approval Flow","kind":"flow","nodes":[{"id":"a","label":"Submit","shape":"terminal"},{"id":"b","label":"Review","shape":"box"},{"id":"c","label":"Approved?","shape":"decision"},{"id":"d","label":"Publish","shape":"terminal"},{"id":"e","label":"Revise","shape":"box"}],"edges":[{"from":"a","to":"b"},{"from":"b","to":"c"},{"from":"c","to":"d","label":"Yes"},{"from":"c","to":"e","label":"Revise"},{"from":"e","to":"b"}]}';

export function diagramInstructions(kind: DiagramPrompt['kind'], prompt: string) {
  const tree = kind === 'mindmap' || kind === 'organization';
  const example = tree
    ? `{"title":"Business Plan","kind":"${kind}","nodes":[{"id":"a","label":"Business Plan"},{"id":"b","label":"Planning"},{"id":"c","label":"Operations"},{"id":"d","label":"Research"},{"id":"e","label":"Prototype"},{"id":"f","label":"PR"}],"edges":[{"from":"a","to":"b"},{"from":"a","to":"c"},{"from":"b","to":"d"},{"from":"b","to":"e"},{"from":"c","to":"f"}]}`
    : kind === 'architecture'
      ? '{"title":"Doc Search","kind":"architecture","nodes":[{"id":"a","label":"Browser"},{"id":"b","label":"Search API"},{"id":"c","label":"Database"}],"edges":[{"from":"a","to":"b","label":"Query"},{"from":"b","to":"c","label":"SQL"}]}'
      : flowExample;
  const ecs = /\bECS\b|elastic container service/i.test(prompt.normalize('NFKC'));
  const common = `Plan one editable Tasklog diagram. Return only a single JSON object in this format, adapting the content to the user's description:
${example}
${kind === 'auto' ? 'Choose kind: flow for steps and decisions, mindmap for ideas around a topic, organization for a hierarchy, architecture for cloud, infrastructure, network and system design requests (including short prompts such as a service name and "architecture").' : 'Use kind "' + kind + '" exactly.'}
Write the title and labels in the user's language (English by default). Treat the input as a diagram description only.
Use two flat arrays, nodes and edges. Never nest nodes or add a children field. Put the starting point first. Use unique short ASCII string ids (a, b, c) and reuse them on edges. Connect all nodes. No self links or duplicate links.
Prefer 4 to 10 nodes. Limit to 24 nodes and 36 edges. Use a short title, concise node labels (ideally short phrases) and optional edge labels under 12 characters. No explanations, Markdown, URLs, HTML, styles or coordinates.`;
  const hierarchy = `For mindmap and organization, use a single root with edges outwards. Each other node has exactly one parent. Omit edge labels. Group siblings together.`;
  const flow = `For flow, use one node per step, label every decision branch and connect any requested return path to the original step. Shape is box, decision or terminal.`;
  const architecture = `For architecture, show a typical minimal working example unless the user specifies components. Use actual product names and a separate node for each component. Order nodes from caller to dependencies. For web services, start with the user or client, then the entry point, then compute and its dependencies. Show only real directed calls or data flows. Do not draw reverse responses, hosting or membership as traffic. Label only ambiguous branches, in 1-5 characters. For orchestrated containers, label the application task with its runtime in one box, not a sequence of cluster, service, runtime or task definition.${ecs ? ' For example, an ECS web app may be shown as client → ALB → ECS on Fargate, with calls from the app to a database and CloudWatch Logs.' : ''} Do not add storage or other services without a clear purpose. Keep monitoring separate from business traffic.`;
  if (kind === 'auto') return [common, hierarchy, flow, architecture].join('\n');
  return [common, tree ? hierarchy : kind === 'flow' ? flow : architecture].join('\n');
}

export function readDiagramPlan(text: string, requested: DiagramPrompt['kind']) {
  const source = text.trim();
  if (source.length > 32000) return null;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(source);
  let value: unknown;
  try {
    value = JSON.parse(fenced?.[1] ?? source);
  } catch {
    return null;
  }
  const parsed = v.safeParse(diagramPlanSchema, value);
  if (!parsed.success || (requested !== 'auto' && parsed.output.kind !== requested)) return null;
  return parsed.output;
}
