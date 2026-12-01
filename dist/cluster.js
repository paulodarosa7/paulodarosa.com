'use strict';

// Interactive teaching model. No requests are sent to a real cluster.
(() => {
  const dialog = document.querySelector('#project-dialog');
  const content = document.querySelector('#dialog-content');
  const scenarios = [
    { name: 'Carga leve', total: 800, concurrency: 20, rate: 9 },
    { name: 'Carga de referência', total: 1200, concurrency: 40, rate: 22 },
    { name: 'Saturação', total: 2000, concurrency: 75, rate: 38 }
  ];
  let timer, panel, state;
  let selected = 1;
  const stop = () => { clearInterval(timer); timer = null; };
  dialog.addEventListener('close', stop);
  const number = value => value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  const query = selector => panel.querySelector(selector);
  const set = (selector, value) => { query(selector).textContent = value; };
  const activePods = () => state.pods.filter(pod => pod.node >= 0 && pod.ready <= state.tick && !(state.failed && pod.node === 1));
  const average = () => {
    const active = activePods();
    return active.length ? Math.round(active.reduce((sum, pod) => sum + pod.cpu, 0) / active.length) : 0;
  };
  const desired = () => Math.min(10, Math.max(4, Math.ceil(state.pods.length * average() / 100)));

  function event(reason, detail) {
    state.events.unshift({ tick: state.tick, reason, detail });
    state.events.length = Math.min(state.events.length, 30);
    const line = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = '+' + String(state.tick).padStart(3, '0') + 's';
    const label = document.createElement('b');
    label.textContent = reason;
    const text = document.createElement('span');
    text.textContent = detail;
    line.append(time, label, text);
    query('.sim-events').prepend(line);
    while (query('.sim-events').children.length > 30) query('.sim-events').lastElementChild.remove();
    set('.sim-status', detail);
  }

  function reset() {
    state = { queue: [], completed: 0, submitted: 0, total: 0, pending: 0, tick: 0, cooldown: 0,
      pods: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, node: i % 2, cpu: 0, ready: 0, processed: 0, credit: 0 })),
      paused: false, failed: false, throughput: 0, latencies: [], events: [], api: [0, 0], running: false, finished: false };
    panel.querySelectorAll('.sim-pods, .sim-pending-pods').forEach(node => node.replaceChildren());
    query('.sim-events').replaceChildren();
    panel.dataset.paused = false;
    event('ClusterReady', 'Quatro workers prontos em dois nós. Escolha uma carga e inicie a simulação.');
    render();
  }

  function submit(count) {
    for (let i = 0; i < count; i++) {
      state.api[state.failed ? 0 : state.submitted % 2]++;
      state.queue.push(state.tick);
      state.submitted++;
    }
  }

  function burst() {
    state.total += 160;
    submit(160);
    state.running = true;
    state.finished = false;
    event('BurstReceived', '160 submissões extras recebidas pelas APIs e adicionadas à fila Redis.');
    render();
  }

  function start() {
    reset();
    state.total = scenarios[selected].total;
    state.pending = state.total;
    state.running = true;
    event('LoadStarted', number(state.total) + ' submissões programadas. Perfil de concorrência ' + scenarios[selected].concurrency + '.');
    render();
  }

  function failure() {
    state.failed = !state.failed;
    if (state.failed) {
      state.pods.filter(pod => pod.node === 1).forEach(pod => {
        pod.node = state.pods.filter(p => p.node === 0).length < 5 ? 0 : -1; pod.ready = pod.node < 0 ? Infinity : state.tick + 4; pod.cpu = 0; pod.credit = 0;
      });
      event('NodeNotReady', 'Worker-2 indisponível. A API restante recebe o tráfego; até cinco workers cabem no Worker-1. Réplicas excedentes aguardam capacidade em Pending.');
    } else {
      state.pods.forEach((pod, i) => {
        { pod.node = i % 2; pod.ready = state.tick + 3; pod.cpu = 0; pod.credit = 0; }
      });
      event('NodeRecovered', 'Worker-2 restaurado. Redistribuição didática dos workers entre os dois nós.');
    }
    render();
  }

  function advance() {
    if (state.paused || document.hidden || !dialog.open) return;
    state.tick++;
    if (state.pending > 0) {
      const count = Math.min(state.pending, scenarios[selected].rate);
      submit(count);
      state.pending -= count;
    }
    state.pods.filter(pod => pod.ready === state.tick).forEach(pod => event('PodReady', 'Worker-' + pod.id + ' pronto no nó ' + (pod.node + 1) + ', consumindo a fila Redis.'));
    const active = activePods();
    const pressure = Math.min(150, state.queue.length / Math.max(1, active.length) * 12);
    const capacity = state.failed ? 7 : 14;
    let completed = 0;
    active.forEach((pod, i) => {
      pod.cpu = Math.max(0, Math.round(pod.cpu + (Math.min(150, pressure + (pressure ? (i % 3 - 1) * 4 : 0)) - pod.cpu) * .65));
      pod.credit = state.queue.length ? pod.credit + Math.min(1.4, capacity / active.length) : 0;
      const count = Math.min(state.queue.length, Math.floor(pod.credit));
      pod.credit -= count;
      for (let j = 0; j < count; j++) state.latencies.push(state.tick - state.queue.shift() + 1);
      state.latencies = state.latencies.slice(-200);
      state.completed += count; pod.processed += count; completed += count;
    });
    state.throughput = completed;
    if (state.queue.length && average() > 110 && state.pods.length < 10 && state.tick >= state.cooldown) {
      const count = desired();
      while (state.pods.length < count) {
        const id = state.pods.length + 1;
        const node = state.failed ? (state.pods.filter(p => p.node === 0).length < 5 ? 0 : -1) : state.pods.filter(pod => pod.node === 0).length <= state.pods.filter(pod => pod.node === 1).length ? 0 : 1;
        state.pods.push({ id, node, cpu: 0, ready: node < 0 ? Infinity : state.tick + 3, processed: 0, credit: 0 });
        event(node < 0 ? 'FailedScheduling' : 'Scheduled', node < 0 ? 'Worker-' + id + ' Pending: capacidade insuficiente no nó disponível.' : 'Worker-' + id + ' alocado no nó ' + (node + 1) + '. Preparando o container…');
      }
      state.cooldown = state.tick + 4;
      event('SuccessfulRescale', 'CPU média acima do alvo. HPA solicita ' + count + ' réplicas; limite de dez workers.');
    }
    if (state.running && !state.pending && !state.queue.length && !state.finished) {
      state.finished = true; state.running = false;
      event('LoadCompleted', number(state.completed) + ' submissões concluídas. Escolha outro cenário para comparar.');
    }
    render();
  }

  function render() {
    const avg = average();
    panel.dataset.running = state.queue.length > 0 && !state.paused;
    panel.dataset.paused = state.paused;
    const sorted = [...state.latencies].sort((a, b) => a - b);
    const p95 = sorted.length ? sorted[Math.ceil(sorted.length * .95) - 1] : 0;
    const metrics = [state.pods.length + ' / 10', number(state.queue.length), number(state.throughput) + '/s', p95 + ' s', number(state.completed) + ' / ' + number(state.total), avg + '%'];
    panel.querySelectorAll('.sim-metrics strong').forEach((el, i) => { el.textContent = metrics[i]; });
    set('[data-hpa]', avg > 110 ? state.pods.length === 10 ? 'Limite atingido' : 'Expandindo capacidade' : 'Capacidade estável');
    set('[data-formula]', state.pods.length + ' × ' + avg + '% / 100% → ' + desired() + ' réplicas');
    set('[data-client]', number(state.pending) + ' a enviar · ' + number(state.submitted) + ' recebidas');
    set('[data-queue]', number(state.queue.length) + ' aguardando execução');
    set('[data-start]', state.running ? 'Reiniciar cenário' : 'Iniciar simulação');
    set('[data-pause]', state.paused ? 'Continuar' : 'Pausar');
    set('[data-fail]', state.failed ? 'Restaurar Worker-2' : 'Simular falha do Worker-2');
    query('[data-fail]').setAttribute('aria-pressed', String(state.failed));
    query('[data-pause]').setAttribute('aria-pressed', String(state.paused));
    panel.querySelectorAll('[data-scenario]').forEach((button, i) => button.setAttribute('aria-pressed', String(i === selected)));
    panel.querySelectorAll('.sim-node').forEach((node, i) => {
      const pods = state.pods.filter(pod => pod.node === i);
      node.dataset.offline = state.failed && i === 1;
      node.querySelector('.node-state').textContent = state.failed && i === 1 ? 'Indisponível' : pods.length + ' workers · Disponível';
      node.querySelector('.api-count').textContent = number(state.api[i]) + ' recebidas' + (state.failed && i === 1 ? ' · offline' : '');
      node.querySelector('.node-cpu').textContent = number(Math.min(100, Math.round(pods.reduce((sum, pod) => sum + pod.cpu, 0) / 7.5))) + '%';
    });
    state.pods.forEach(pod => {
      let card = query('[data-pod="' + pod.id + '"]');
      if (!card) {
        card = document.createElement('article'); card.className = 'sim-pod'; card.dataset.pod = pod.id;
        card.innerHTML = '<header><b>worker-' + String(pod.id).padStart(2, '0') + '</b><span class="pod-value"></span></header><small class="pod-phase"></small><div class="sim-bar"><i></i></div><small class="pod-resources"></small><div class="sim-memory"><i></i></div><div class="pod-slots"><span>Execução 01</span><span>Execução 02</span></div><footer class="pod-jobs"></footer>';
      }
      const target = pod.node < 0 ? query('.sim-pending-pods') : panel.querySelectorAll('.sim-pods')[pod.node];
      if (card.parentNode !== target) target.append(card);
      const ready = pod.ready <= state.tick;
      card.dataset.hot = pod.cpu >= 100;
      card.dataset.busy = ready && state.queue.length > 0;
      card.dataset.ready = ready;
      card.querySelector('.pod-value').textContent = ready ? pod.cpu + '%' : pod.node < 0 ? 'Pending' : 'Criando…';
      card.querySelector('.pod-phase').textContent = ready ? 'Ready · CPU / request 500m' : pod.node < 0 ? 'Sem capacidade disponível' : 'ContainerCreating';
      card.querySelector('.sim-bar i').style.transform = 'scaleX(' + Math.min(1, pod.cpu / 100) + ')';
      card.querySelector('.sim-memory i').style.transform = 'scaleX(' + (128 + pod.cpu * 1.4) / 2048 + ')';
      card.querySelector('.pod-resources').textContent = Math.round(pod.cpu * 5) + 'm CPU · ' + Math.round(128 + pod.cpu * 1.4) + ' MiB';
      card.querySelector('.pod-jobs').textContent = number(pod.processed) + ' concluídas';
    });
  }

  function open() {
    stop();
    const node = i => `<section class="sim-node"><div class="node-heading"><div><p class="eyebrow">Nó de execução ${i + 1} · AMD64</p><h3>Worker-${i + 1}</h3></div><div class="node-load"><strong class="node-cpu">0%</strong><small>CPU do nó*</small></div></div><p class="node-state"></p><div class="sim-services"><div><b>Judge0 API</b><span class="api-count"></span></div><div class="data-pod"><b>Pod Redis</b><span>${i === 0 ? 'Primário · Fila Resque' : 'Réplica'}</span></div><div class="data-pod"><b>Pod PostgreSQL</b><span>${i === 0 ? 'Réplica' : 'Primário · Persistência'}</span></div></div><div class="sim-pods"></div></section>`;
    content.innerHTML = `<section class="cluster-sim"><p class="eyebrow">Judge0 · laboratório interativo</p><h2 id="dialog-title">Uma submissão.<br>Todo um cluster em movimento.</h2><p class="sim-intro">Envie uma carga, acompanhe o processamento e descubra como o cluster ganha capacidade. Cada etapa acontece aqui, em uma simulação didática.</p><div class="sim-scenarios" role="group" aria-label="Cenário de carga">${scenarios.map((s, i) => `<button type="button" data-scenario="${i}" aria-pressed="${selected === i}"><span>0${i + 1} · ${s.name}</span><strong>${number(s.total)} submissões</strong><small>Concorrência ${s.concurrency}</small></button>`).join('')}</div><div class="sim-controls"><button type="button" data-start>Iniciar simulação</button><button type="button" data-send="160">+160 submissões</button><button type="button" data-pause aria-pressed="false">Pausar</button><button type="button" data-fail aria-pressed="false">Simular falha do Worker-2</button><button type="button" data-reset>Reiniciar</button></div><div class="sim-metrics">${['Réplicas de workers', 'Fila Redis / Resque', 'Vazão simulada', 'Latência p95 simulada', 'Concluídas / planejadas', 'CPU média / request'].map(label => `<div><span>${label}</span><strong>0</strong></div>`).join('')}</div><div class="sim-route"><div class="route-endpoint"><small>CLIENTE · POST /submissions</small><strong>Submissões de código</strong><span data-client></span></div><div class="route-wire" aria-hidden="true"><i></i></div><div class="route-endpoint"><small>SERVICE · ROUND-ROBIN</small><strong>API 01 ↔ API 02</strong><span>Distribuição das requisições</span></div><div class="route-wire" aria-hidden="true"><i></i></div><div class="route-endpoint"><small>REDIS / RESQUE</small><strong>Fila compartilhada</strong><span data-queue></span></div></div><div class="sim-controller"><div><span class="eyebrow">HPA · alvo de CPU 100%</span><strong data-hpa></strong></div><code data-formula></code></div><div class="sim-topology"><aside class="sim-control-plane"><p class="eyebrow">Control plane · ARM</p><h3>O coordenador</h3><p>Gerencia o cluster. Os códigos são executados nos nós AMD64.</p><ul><li><b>API server</b><span>Disponível</span></li><li><b>etcd</b><span>Estado do cluster</span></li><li><b>Scheduler</b><span>Aloca os pods</span></li><li><b>Controller</b><span>Reconcilia réplicas</span></li></ul><small>Workers: COUNT=2<br>CPU request: 500m<br>CPU limit: 1500m<br>Memória limit: 2048 MiB</small></aside><div class="sim-nodes">${node(0)}${node(1)}</div></div><section class="sim-pending"><h3>Réplicas aguardando capacidade</h3><div class="sim-pending-pods"></div></section><p class="sim-status" role="status" aria-live="polite"></p><section class="sim-event-panel" aria-label="Histórico de eventos"><div class="sim-event-heading"><h3>O que acontece no cluster</h3><code>kubectl get events --watch</code></div><ol class="sim-events" aria-label="Eventos mais recentes primeiro"></ol></section><p class="sim-note">Modelo didático em tempo acelerado. Todas as métricas são simuladas, não são resultados do TCC. Cada ciclo representa um segundo; a latência inclui a espera na fila. O HPA ilustrado usa a média de CPU relativa ao request, alvo de 100%, tolerância simplificada e limite de 4–10 réplicas. A barra preenche em 100%; o valor pode ultrapassar o request. O modelo limita cada nó a cinco workers; réplicas excedentes ficam Pending. Esse teto didático representa a restrição física, não uma regra geral do Kubernetes. Memória e perfis de concorrência são aproximações. Redis primário no Worker-1 e réplica no Worker-2; PostgreSQL réplica no Worker-1 e primário no Worker-2. O cenário de falha pressupõe promoção da réplica PostgreSQL e simplifica esse processo; não simula seu tempo de recuperação. A restauração redistribui os pods para fins didáticos; o Kubernetes não faz esse rebalanceamento automaticamente. Não há redução automática de réplicas nesta demonstração.</p><button type="button" class="detail-link" data-back>Voltar à pesquisa</button></section>`;
    panel = content.querySelector('.cluster-sim');
    reset();
    query('[data-start]').addEventListener('click', start);
    query('[data-send]').addEventListener('click', burst);
    query('[data-fail]').addEventListener('click', failure);
    panel.querySelectorAll('[data-scenario]').forEach(button => button.addEventListener('click', () => { selected = Number(button.dataset.scenario); reset(); }));
    query('[data-pause]').addEventListener('click', () => {
      state.paused = !state.paused;
      panel.getAnimations({ subtree: true }).forEach(animation => state.paused ? animation.pause() : animation.play());
      render();
    });
    query('[data-reset]').addEventListener('click', reset);
    query('[data-back]').addEventListener('click', () => {
      stop(); content.replaceChildren(document.querySelector('#project-judge0').content.cloneNode(true));
      content.querySelector('.simulate-launch').focus();
    });
    dialog.scrollTop = 0;
    query('[data-start]').focus({ preventScroll: true });
    timer = setInterval(advance, 800);
  }
  content.addEventListener('click', event => { if (event.target.closest('.simulate-launch')) open(); });
})();
