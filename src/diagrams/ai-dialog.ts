import { api, esc, isSpaceAdmin } from '../api.ts';
import { icon } from '../icons.ts';
import { attachImeGuard, isImeComposing } from '../ime.ts';
import { diagramKinds, diagramPromptLimit, type DiagramPlan, type DiagramPrompt } from '../../spec/diagrams/ai-plan.ts';
import type { Scene } from '../../spec/diagrams/scene.ts';
import { diagramFromTemplate } from '../../spec/diagrams/templates.ts';
import { prepareIcons } from './icon-fonts.ts';
import { openDiagramPanel } from './dialog.ts';
import { drawTemplate } from './template-previews.ts';
import './ai-dialog.css';

const formats = {
  flow: [
    'Workflow',
    'Expense request',
    'An employee submits an expense request and a manager reviews it. If approved, accounting pays it; if returned, the requester revises and resubmits.',
    'flow',
  ],
  mindmap: [
    'Mind map',
    'New service',
    'Expand a new budgeting app concept across three areas: users, core features, and acquisition channels.',
    'mind',
  ],
  organization: [
    'Org chart',
    'Dev team',
    'Place a Product team and a Platform team under the VP of Engineering. Product covers planning, design, and dev; Platform covers ops and QA.',
    'organization',
  ],
  architecture: [
    'System architecture',
    'Booking system',
    'A user browser calls the Booking API, which checks availability in the database. Once confirmed, a notification is sent via an email delivery service.',
    'system',
  ],
} as const;

interface Options {
  destinations: HTMLSelectElement | null;
  destination: string;
  onUse: (scene: Scene, title: string, projectId?: number) => void;
}

export function openDiagramGenerator(signal: AbortSignal, options: Options) {
  const ai = document.body.dataset.ai === 'on';
  const title = ai ? 'Generate with AI' : 'Create from text';
  openDiagramPanel(title, signal, (panel, close, dialog) => {
    dialog.classList.add('diagram-generator');
    const describe = ai ? 'What diagram do you want to create?' : 'Enter steps in order';
    const example = ai ? formats.flow[2] : 'Receive inquiry -> Review details -> Reply -> Done';
    panel.innerHTML = `<form>
      <fieldset>
        <label for="diagram-prompt">${describe}</label>
        <textarea id="diagram-prompt" class="form-control" name="prompt" maxlength="${diagramPromptLimit}" placeholder="e.g. ${example}" required></textarea>
        <div class="generator-count"><small></small></div>
        <div class="generator-examples"><span>Examples</span>
          ${(ai ? diagramKinds : (['flow'] as const)).map((kind) => `<button type="button" data-example="${kind}">${ai ? formats[kind][1] : 'Inquiry handling'}</button>`).join('')}
          ${ai ? '<button type="button" data-example="ecs">AWS ECS</button>' : ''}
        </div>
        ${
          ai
            ? `<label for="diagram-kind">Diagram type</label>
        <select class="form-control" id="diagram-kind" name="kind">
          <option value="auto">Auto</option>
          ${diagramKinds.map((kind) => `<option value="${kind}">${formats[kind][0]}</option>`).join('')}
        </select>`
            : '<p>Separate 2 to 24 steps with arrows (->) or line breaks to connect them in order.</p>'
        }
        <button type="submit" class="btn btn-primary" disabled>${icon(ai ? 'sparkle' : 'diagram')}<span>Generate draft</span></button>
        <p class="generator-privacy">${ai ? 'Only your prompt and diagram type are sent to the AI configured for this space.' : 'This draft is generated inside your browser. AI diagram generation from text requires ' + (isSpaceAdmin() ? '<a href="/org?section=ai" data-nav="/org?section=ai">AI assistant settings</a>' : 'an administrator to configure the AI assistant') + '.'}</p>
      </fieldset>
      <p role="alert" hidden></p>
    </form>
    <section class="generator-preview" aria-label="Diagram preview">
      <header><strong></strong><span></span>
        <button type="button" data-connections aria-pressed="false" hidden>View as text</button>
        <button type="button" data-zoom aria-pressed="false">${icon('search', 14)}Zoom in</button>
      </header>
      <div class="generator-canvas">
        <div class="generator-viewport" tabindex="0" aria-label="Draft viewport"><canvas width="1320" height="960" role="img"></canvas></div>
        <ol class="generator-connections" aria-label="Shape connections" hidden></ol>
        <div class="generator-loading" hidden><div class="diagram-spinner" aria-hidden="true"></div><strong>Generating draft</strong></div>
      </div>
      <div class="generator-options">
        <p role="status" aria-live="polite">Review the draft before creating the diagram.</p>
        <label hidden><input type="checkbox" checked> Show icons</label>
      </div>
      <footer>
        <label>Save to<span data-destination>${esc(options.destination)}</span></label>
        <button type="button" class="btn btn-primary" data-use disabled>Create &amp; edit${icon('arrowRight')}</button>
      </footer>
    </section>`;
    const form = panel.querySelector('form')!;
    const controls = form.querySelector('fieldset')!;
    const input = form.querySelector('textarea')!;
    const select = form.querySelector('select');
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    const error = form.querySelector<HTMLElement>('[role=alert]')!;
    const count = form.querySelector('small')!;
    const preview = panel.querySelector<HTMLElement>('.generator-preview')!;
    const status = preview.querySelector<HTMLElement>('[role=status]')!;
    const icons = preview.querySelector<HTMLInputElement>('[type=checkbox]')!;
    const loading = preview.querySelector<HTMLElement>('.generator-loading')!;
    const canvas = preview.querySelector('canvas')!;
    const use = preview.querySelector<HTMLButtonElement>('[data-use]')!;
    const destinations = options.destinations?.cloneNode(true) as HTMLSelectElement | undefined;
    if (destinations && options.destinations) {
      destinations.value = options.destinations.value;
      preview.querySelector('[data-destination]')!.replaceWith(destinations);
    }
    const controller = new AbortController();
    const release = attachImeGuard(input);
    const viewport = preview.querySelector<HTMLElement>('.generator-viewport')!;
    const zoom = preview.querySelector<HTMLButtonElement>('[data-zoom]')!;
    const toggle = preview.querySelector<HTMLButtonElement>('[data-connections]')!;
    const connections = preview.querySelector<HTMLOListElement>('.generator-connections')!;
    let shownKind: DiagramPlan['kind'] = 'flow';
    let showing: Scene['pages'][number] | undefined;
    function redraw() {
      if (!showing || !dialog.open || viewport.hidden) return;
      drawTemplate(canvas, showing, undefined, {
        width: viewport.clientWidth,
        height: viewport.clientHeight,
        zoom: zoom.getAttribute('aria-pressed') === 'true',
      });
    }
    function magnify(enabled: boolean) {
      zoom.setAttribute('aria-pressed', String(enabled));
      zoom.innerHTML = enabled ? 'Fit view' : icon('search', 14) + 'Zoom in';
      redraw();
      const wide = viewport.scrollWidth - viewport.clientWidth;
      const tall = viewport.scrollHeight - viewport.clientHeight;
      // Trees grow down from the middle, service flows from the left, maps from the centre.
      viewport.scrollLeft = enabled && shownKind !== 'architecture' ? wide / 2 : 0;
      viewport.scrollTop = enabled && ['mindmap', 'architecture'].includes(shownKind) ? tall / 2 : 0;
    }
    function showConnections(open: boolean) {
      viewport.hidden = zoom.hidden = open;
      connections.hidden = !open;
      toggle.textContent = open ? 'Back to diagram' : 'View as text';
      toggle.setAttribute('aria-pressed', String(open));
    }
    toggle.onclick = () => {
      showConnections(!!connections.hidden);
      redraw();
    };
    zoom.onclick = () => magnify(zoom.getAttribute('aria-pressed') !== 'true');
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(redraw);
    observer?.observe(viewport);
    dialog.addEventListener(
      'close',
      () => {
        observer?.disconnect();
        controller.abort();
        release();
      },
      { once: true }
    );
    let result: { scene: Scene; source: DiagramPrompt } | undefined;
    const current = (): DiagramPrompt => ({ kind: (select?.value ?? 'flow') as DiagramPrompt['kind'], prompt: input.value.trim() });
    function paint(scene: Scene, kind: DiagramPlan['kind'], plan?: DiagramPlan) {
      shownKind = kind;
      const sample = !plan;
      toggle.hidden = sample;
      if (plan) {
        const names = new Map(plan.nodes.map((node) => [node.id, node.label]));
        connections.innerHTML = plan.edges
          .map(
            (edge) => `<li>
          <span>${esc(names.get(edge.from))}</span>
          <span>${edge.label ? '<small>' + esc(edge.label) + '</small>' : ''}${icon('arrowRight', 16)}</span>
          <span>${esc(names.get(edge.to))}</span>
        </li>`
          )
          .join('');
        connections.scrollTop = 0;
      }
      showConnections(false);
      const page = scene.pages[0];
      const labels = page.elements.flatMap((n) => (n.kind !== 'connector' && 'text' in n && n.text ? [n.text] : []));
      preview.querySelector('header strong')!.textContent = page.name;
      preview.querySelector('header span')!.textContent = sample ? 'Sample' : labels.length + ' shapes';
      canvas.setAttribute('aria-label', (sample ? 'Sample ' : '') + page.name + ' ' + labels.join(', '));
      showing = page;
      magnify(false);
    }
    function sample() {
      const choice = current().kind;
      const kind = choice === 'auto' ? 'flow' : choice;
      paint(diagramFromTemplate(formats[kind][3]), kind);
    }
    function update() {
      const { prompt, kind } = current();
      count.textContent = input.value.length.toLocaleString('en-US') + ' / 2,000';
      submit.disabled = !prompt;
      const matches = result?.source.prompt === prompt && result.source.kind === kind;
      use.disabled = controls.disabled || !matches;
      if (result && error.hidden)
        status.textContent = matches ? 'You can still edit shapes, lines, and text after creation.' : 'Input changed. Please generate again.';
      submit.querySelector('span')!.textContent = controls.disabled ? 'Generating...' : matches && ai ? 'Generate again' : 'Generate draft';
    }
    function changed() {
      error.hidden = true;
      update();
    }
    for (const button of form.querySelectorAll<HTMLButtonElement>('[data-example]')) {
      button.onclick = () => {
        const ecs = button.dataset.example === 'ecs';
        const kind = ecs ? 'architecture' : (button.dataset.example as DiagramPlan['kind']);
        input.value = ecs ? 'Standard AWS ECS architecture' : ai ? formats[kind][2] : example;
        if (select) select.value = kind;
        if (!result) sample();
        changed();
        input.focus();
      };
    }
    input.oninput = changed;
    if (select)
      select.onchange = () => {
        if (!result) sample();
        changed();
      };
    input.onkeydown = (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !isImeComposing(event)) {
        event.preventDefault();
        form.requestSubmit();
      }
    };
    const active = () => !signal.aborted && dialog.isConnected && dialog.open;
    async function generate() {
      const source = current();
      if (controls.disabled || !source.prompt) return;
      controls.disabled = true;
      icons.disabled = toggle.disabled = zoom.disabled = true;
      error.hidden = true;
      loading.hidden = false;
      preview.setAttribute('aria-busy', 'true');
      update();
      status.textContent = 'Generating draft...';
      try {
        const { sceneFromPlan, planFromSteps } = await import('./ai-scene.ts');
        if (!active()) return;
        const plan: DiagramPlan = ai
          ? (await api('/api/ai/diagram', { method: 'POST', body: source, signal: controller.signal })).plan
          : planFromSteps(source.prompt);
        if (!active()) return;
        const decorated = sceneFromPlan(plan);
        const hasIcons = decorated.pages[0].elements.some((e) => e.kind === 'rect' && e.icon);
        if (hasIcons) await prepareIcons(decorated.pages[0]);
        if (!active()) return;
        icons.closest('label')!.hidden = !hasIcons;
        // This toggle only changes local presentation, even when the prompt has been edited.
        const showResult = () => {
          const scene = hasIcons && !icons.checked ? sceneFromPlan(plan, false) : decorated;
          paint(scene, plan.kind, plan);
          result = { scene, source };
        };
        icons.onchange = showResult;
        showResult();
        if (preview.getBoundingClientRect().top > form.getBoundingClientRect().top) preview.scrollIntoView({ block: 'nearest' });
      } catch (err) {
        if (!active()) return;
        error.hidden = false;
        error.textContent = err instanceof Error ? err.message : 'Failed to generate draft. Please try again.';
        status.textContent = result ? 'Showing previous draft.' : 'Showing sample.';
      } finally {
        loading.hidden = true;
        preview.setAttribute('aria-busy', 'false');
        controls.disabled = false;
        icons.disabled = toggle.disabled = zoom.disabled = false;
        update();
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      void generate();
    };
    use.onclick = () => {
      if (!result || use.disabled || signal.aborted) return;
      use.disabled = true;
      close();
      options.onUse(result.scene, result.scene.pages[0].name, destinations?.value ? Number(destinations.value) : undefined);
    };
    sample();
    update();
    input.focus({ preventScroll: true });
  });
}
