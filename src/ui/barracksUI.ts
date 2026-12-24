import { SCENARIO_META } from '../sim/config';
import type { BarracksState, GameMode, OperatorProfile } from '../sim/types';
import type { DebriefSummary } from '../meta/barracks';
import type { PortraitPreviewAPI } from './polishContracts';

export interface BarracksUICallbacks {
  onDeploySolo: (mode: GameMode, selectedIds: string[]) => void;
  onJoinCoop: (roomId: string, mode: GameMode, selectedIds: string[]) => void;
  onReadyCoop: () => void;
  onRecruit: () => void;
  onCloseDebrief: () => void;
  onWatchTape: () => void;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function statBar(label: string, val: number): string {
  const pct = Math.max(10, Math.min(100, Math.round(((val - 0.5) / 1.0) * 100)));
  return `
    <div class="stat-row">
      <span class="stat-label">${label}</span>
      <div class="stat-track"><div class="stat-fill" style="width:${pct}%"></div></div>
      <span class="stat-val">${Math.round(val * 100)}</span>
    </div>
  `;
}

export class BarracksUI {
  private container: HTMLElement;
  private selectedMode: GameMode = 'RAID';
  private selectedSquadIds = new Set<string>();
  private inspectedOpId: string | null = null;
  private activeTab: 'ROSTER' | 'MEMORIAL' = 'ROSTER';
  private coopStatus = 'OFFLINE // SOLO READY';
  private coopRoomId = 'SAND-01';
  private coopPlayers: string[] = [];
  private debrief: DebriefSummary | null = null;
  private barracks: BarracksState | null = null;
  private callbacks: BarracksUICallbacks;
  private portraitPreview: PortraitPreviewAPI | null = null;
  private portraitRaf = 0;
  private portraitLastTime = 0;
  private portraitAccum = 0;

  public setPortraitPreview(api: PortraitPreviewAPI): void {
    this.portraitPreview = api;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - this.portraitLastTime) / 1000 || 0.016);
      this.portraitLastTime = now;
      if (
        this.portraitPreview &&
        this.container.style.display !== 'none' &&
        this.container.querySelector('[data-testid="portrait-host"]')
      ) {
        this.portraitAccum += dt;
        if (this.portraitAccum >= 1 / 24) {
          this.portraitPreview.update(this.portraitAccum);
          this.portraitAccum = 0;
        }
      }
      this.portraitRaf = requestAnimationFrame(tick);
    };
    this.portraitLastTime = performance.now();
    this.portraitRaf = requestAnimationFrame(tick);
  }

  constructor(container: HTMLElement, callbacks: BarracksUICallbacks) {
    this.container = container;
    this.callbacks = callbacks;
  }

  public setBarracks(state: BarracksState): void {
    this.barracks = state;
    // Ensure up to 5 alive operators are selected by default
    for (const id of [...this.selectedSquadIds]) {
      if (!state.roster.some((o) => o.id === id)) {
        this.selectedSquadIds.delete(id);
      }
    }
    for (const op of state.roster) {
      if (this.selectedSquadIds.size >= 5) break;
      this.selectedSquadIds.add(op.id);
    }
    if (!this.inspectedOpId && state.roster.length > 0) {
      this.inspectedOpId = state.roster[0].id;
    }
    this.render();
  }

  public setCoopStatus(text: string, players?: string[]): void {
    this.coopStatus = text;
    if (players) this.coopPlayers = players;
    this.render();
  }

  public showDebrief(debrief: DebriefSummary, updatedBarracks: BarracksState): void {
    this.debrief = debrief;
    this.barracks = updatedBarracks;
    this.setBarracks(updatedBarracks);
  }

  public clearDebrief(): void {
    this.debrief = null;
    this.render();
  }

  public setVisible(visible: boolean): void {
    this.container.style.display = visible ? 'flex' : 'none';
  }

  public getSelectedIds(): string[] {
    return [...this.selectedSquadIds].slice(0, 5);
  }

  public getSelectedMode(): GameMode {
    return this.selectedMode;
  }

  public render(): void {
    if (!this.barracks) return;
    const b = this.barracks;
    const inspected: OperatorProfile | undefined =
      b.roster.find((o) => o.id === this.inspectedOpId) ??
      b.memorial.find((o) => o.id === this.inspectedOpId) ??
      b.roster[0];

    const modes: GameMode[] = ['RAID', 'DEFEND', 'NIGHT_RAID'];

    const debriefHtml = this.debrief
      ? `
        <div class="debrief-backdrop" data-testid="debrief-modal">
          <div class="debrief-card">
            <div class="debrief-header ${this.debrief.outcome === 'VICTORY' ? 'win' : 'loss'}">
              <div class="debrief-kicker">AFTER-ACTION REPORT // ${escapeHtml(this.debrief.scenarioName)}</div>
              <h2>${this.debrief.outcome === 'VICTORY' ? 'MISSION ACCOMPLISHED' : 'SQUAD WIPED — MISSION FAILED'}</h2>
            </div>
            <div class="debrief-metrics">
              <div><span>SURVIVORS</span><strong>${this.debrief.survivors}</strong></div>
              <div><span>KIA</span><strong class="text-red">${this.debrief.kiaCount}</strong></div>
              <div><span>HOSTILES KIA</span><strong>${this.debrief.enemiesEliminated}</strong></div>
              <div><span>DURATION</span><strong>${this.debrief.durationSec}s</strong></div>
            </div>
            ${
              this.debrief.kiaEntries.length > 0
                ? `<div class="debrief-section">
                    <h3>KIA MEMORIAL ENTRIES</h3>
                    ${this.debrief.kiaEntries
                      .map(
                        (k) =>
                          `<div class="debrief-kia-item"><strong>${escapeHtml(k.callsign)}</strong> (${escapeHtml(k.fullName)} — ${k.role}): ${escapeHtml(k.kiaStory)}</div>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
            ${
              this.debrief.traitGains.length > 0
                ? `<div class="debrief-section">
                    <h3>PERMANENT COMBAT TRAITS &amp; PTSD RECORDED</h3>
                    ${this.debrief.traitGains
                      .map(
                        (tg) => `
                        <div class="debrief-trait-item ${tg.trait.kind.toLowerCase()}">
                          <div class="trait-head">
                            <strong>${escapeHtml(tg.callsign)}</strong>
                            <span class="trait-pill ${tg.trait.kind.toLowerCase()}">${escapeHtml(tg.trait.name)} (${tg.trait.kind})</span>
                          </div>
                          <p>${escapeHtml(tg.trait.story)}</p>
                        </div>`
                      )
                      .join('')}
                  </div>`
                : ''
            }
            <div class="debrief-footer">
              <span class="hash-tag">SIM HASH: ${this.debrief.finalHash}</span>
              <div style="display:flex;gap:8px;">
                <button class="btn-secondary" data-action="watch-tape" data-testid="btn-watch-tape">WATCH AFTER-ACTION TAPE</button>
                <button class="btn-primary" data-action="close-debrief" data-testid="debrief-continue">RETURN TO BARRACKS</button>
              </div>
            </div>
          </div>
        </div>
      `
      : '';

    this.container.innerHTML = `
      <div class="barracks-shell" data-testid="barracks-screen">
        <header class="barracks-header">
          <div>
            <div class="brand-kicker">18+ TACTICAL CQB COMMAND // DETERMINISTIC 20HZ</div>
            <h1>SANDLINE: <span>BLACK DUST</span></h1>
          </div>
          <div class="unit-badge">
            <div>${escapeHtml(b.unitName)}</div>
            <small>ACTIVE: ${b.roster.length}/${b.maxSlots} &nbsp;|&nbsp; MEMORIAL: ${b.memorial.length} KIA &nbsp;|&nbsp; OPS: ${b.missionHistory.length}</small>
          </div>
        </header>

        <div class="barracks-grid">
          <!-- LEFT: 10-MAN ROSTER & MEMORIAL -->
          <section class="panel roster-panel">
            <div class="panel-bar">
              <div class="tab-group">
                <button class="tab-btn ${this.activeTab === 'ROSTER' ? 'active' : ''}" data-action="tab-roster" data-testid="tab-roster">
                  ACTIVE BARRACKS (${b.roster.length}/${b.maxSlots})
                </button>
                <button class="tab-btn ${this.activeTab === 'MEMORIAL' ? 'active' : ''}" data-action="tab-memorial" data-testid="tab-memorial">
                  KIA MEMORIAL (${b.memorial.length})
                </button>
              </div>
              ${
                b.roster.length < b.maxSlots
                  ? `<button class="btn-secondary btn-sm" data-action="recruit" data-testid="btn-recruit">+ RECRUIT ROOKIE</button>`
                  : `<span class="slots-full">BARRACKS FULL</span>`
              }
            </div>

            ${
              this.activeTab === 'ROSTER'
                ? `<div class="roster-list" data-testid="roster-list">
                    ${b.roster
                      .map((op) => {
                        const sel = this.selectedSquadIds.has(op.id);
                        const insp = inspected?.id === op.id;
                        return `
                          <div class="op-row ${sel ? 'deployed' : ''} ${insp ? 'inspected' : ''}" data-op-id="${op.id}" data-testid="roster-op">
                            <button class="deploy-toggle ${sel ? 'on' : ''}" data-action="toggle-deploy" data-op-id="${op.id}" title="Include in 5-man strike team">
                              ${sel ? 'DEPLOY' : 'BENCH'}
                            </button>
                            <div class="op-row-info" data-action="inspect-op" data-op-id="${op.id}">
                              <div class="op-callsign">${escapeHtml(op.callsign)} <span class="role-tag role-${op.role.toLowerCase()}">${op.role}</span></div>
                              <div class="op-sub">${escapeHtml(op.fullName)} &middot; ${op.missionsSurvived} OPS &middot; ${op.kills} KILLS</div>
                            </div>
                            <div class="op-trait-count" data-action="inspect-op" data-op-id="${op.id}">
                              ${
                                op.traits.length > 0
                                  ? `<span class="trait-badge-mini">${op.traits.length} TRAIT${op.traits.length > 1 ? 'S' : ''}</span>`
                                  : `<span class="muted">CLEAN</span>`
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join('')}
                  </div>`
                : `<div class="memorial-list" data-testid="memorial-list">
                    ${
                      b.memorial.length === 0
                        ? `<div class="empty-note">No operators killed in action yet. Keep them alive.</div>`
                        : b.memorial
                            .map(
                              (k) => `
                              <div class="memorial-card" data-action="inspect-op" data-op-id="${k.id}">
                                <div class="memorial-top">
                                  <strong>${escapeHtml(k.callsign)}</strong> — ${escapeHtml(k.fullName)}
                                  <span class="kia-stamp">KIA</span>
                                </div>
                                <div class="memorial-meta">${k.role} &middot; ${k.missionsSurvived} OPS SURVIVED &middot; ${k.kills} KILLS</div>
                                <p class="memorial-story">${escapeHtml(k.kiaStory ?? 'Fallen in combat.')}</p>
                              </div>`
                            )
                            .join('')
                    }
                  </div>`
            }
          </section>

          <!-- CENTER: SERVICE DOSSIER -->
          <section class="panel dossier-panel" data-testid="operator-dossier">
            <div class="panel-bar"><span>OPERATOR SERVICE DOSSIER</span></div>
            ${
              inspected
                ? `
                  <div class="dossier-body">
                    <div class="portrait-host" data-testid="portrait-host"></div>
                    <div class="dossier-head">
                      <div>
                        <div class="dossier-callsign">${escapeHtml(inspected.callsign)}</div>
                        <div class="dossier-name">${escapeHtml(inspected.fullName)}</div>
                      </div>
                      <span class="role-tag role-${inspected.role.toLowerCase()}">${inspected.role}</span>
                    </div>
                    <div class="dossier-kpis">
                      <div><span>STATUS</span><strong class="${inspected.status === 'KIA' ? 'text-red' : 'text-green'}">${inspected.status}</strong></div>
                      <div><span>MISSIONS</span><strong>${inspected.missionsSurvived}</strong></div>
                      <div><span>KILLS</span><strong>${inspected.kills}</strong></div>
                      <div><span>WOUNDS</span><strong>${inspected.woundsSustained}</strong></div>
                    </div>
                    <div class="dossier-stats">
                      ${statBar('AIM', inspected.stats.aim)}
                      ${statBar('RELOAD', inspected.stats.reload)}
                      ${statBar('COMPOSURE', inspected.stats.composure)}
                      ${statBar('MOBILITY', inspected.stats.moveSpeed)}
                    </div>
                    ${
                      inspected.kiaStory
                        ? `<div class="dossier-kia-box"><strong>KIA RECORD:</strong> ${escapeHtml(inspected.kiaStory)}</div>`
                        : ''
                    }
                    <div class="dossier-traits">
                      <h4>PERMANENT COMBAT TRAITS &amp; TRAUMA (${inspected.traits.length})</h4>
                      ${
                        inspected.traits.length === 0
                          ? `<div class="empty-note">No permanent combat scars or veteran commendations yet.</div>`
                          : inspected.traits
                              .map(
                                (tr) => `
                                <div class="trait-card ${tr.kind.toLowerCase()}" data-testid="dossier-trait">
                                  <div class="trait-head">
                                    <span class="trait-pill ${tr.kind.toLowerCase()}">${escapeHtml(tr.name)}</span>
                                    <small>${escapeHtml(tr.missionName)} (${tr.dateIso})</small>
                                  </div>
                                  <p>${escapeHtml(tr.story)}</p>
                                </div>`
                              )
                              .join('')
                      }
                    </div>
                  </div>
                `
                : `<div class="empty-note">Select an operator to inspect dossier.</div>`
            }
          </section>

          <!-- RIGHT: SCENARIO SELECTOR & CO-OP DEPLOY -->
          <section class="panel deploy-panel">
            <div class="panel-bar"><span>THEATER &amp; DEPLOYMENT</span></div>
            <div class="scenario-list">
              ${modes
                .map((m) => {
                  const meta = SCENARIO_META[m];
                  return `
                    <button class="scenario-card ${this.selectedMode === m ? 'active' : ''}" data-action="select-mode" data-mode="${m}" data-testid="scenario-${m}">
                      <div class="sc-top">
                        <strong>${escapeHtml(meta.name)}</strong>
                        <span class="sc-badge">${meta.subtitle}</span>
                      </div>
                      <p>${escapeHtml(meta.brief)}</p>
                    </button>
                  `;
                })
                .join('')}
            </div>

            <div class="deploy-box">
              <div class="squad-count">STRIKE TEAM READY: <strong>${this.selectedSquadIds.size} / 5</strong></div>
              <button class="btn-primary btn-deploy" data-action="deploy-solo" data-testid="btn-deploy-solo" ${this.selectedSquadIds.size === 0 ? 'disabled' : ''}>
                DEPLOY SOLO (${this.selectedSquadIds.size} OPS)
              </button>
            </div>

            <div class="coop-box">
              <div class="coop-title">5×2 LOCKSTEP CO-OP RELAY</div>
              <div class="coop-controls">
                <input type="text" class="coop-input" data-coop-room value="${escapeHtml(this.coopRoomId)}" maxlength="12" />
                <button class="btn-secondary" data-action="join-coop">JOIN ROOM</button>
                <button class="btn-secondary" data-action="ready-coop">READY</button>
              </div>
              <div class="coop-status">${escapeHtml(this.coopStatus)} ${
                this.coopPlayers.length > 0 ? `(${this.coopPlayers.join(', ')})` : ''
              }</div>
            </div>
          </section>
        </div>
      </div>
      ${debriefHtml}
    `;

    this.bindEvents();
    if (this.portraitPreview && inspected) {
      const host = this.container.querySelector<HTMLElement>('[data-testid="portrait-host"]');
      if (host) {
        if (!host.contains(this.portraitPreview.canvas)) {
          host.innerHTML = '';
          host.appendChild(this.portraitPreview.canvas);
        }
        this.portraitPreview.resize(260, 260);
        this.portraitPreview.setOperator(inspected, inspected.status === 'KIA');
        this.portraitPreview.update(0.016);
      }
    }
  }

  private bindEvents(): void {
    const roomInput = this.container.querySelector<HTMLInputElement>('[data-coop-room]');
    if (roomInput) {
      roomInput.addEventListener('input', () => {
        this.coopRoomId = roomInput.value.trim().toUpperCase() || 'SAND-01';
      });
    }

    this.container.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = el.dataset.action;
        if (action === 'tab-roster') {
          this.activeTab = 'ROSTER';
          this.render();
        } else if (action === 'tab-memorial') {
          this.activeTab = 'MEMORIAL';
          this.render();
        } else if (action === 'recruit') {
          this.callbacks.onRecruit();
        } else if (action === 'inspect-op') {
          const id = el.dataset.opId;
          if (id) {
            this.inspectedOpId = id;
            this.render();
          }
        } else if (action === 'toggle-deploy') {
          const id = el.dataset.opId;
          if (!id) return;
          if (this.selectedSquadIds.has(id)) {
            if (this.selectedSquadIds.size > 1) this.selectedSquadIds.delete(id);
          } else if (this.selectedSquadIds.size < 5) {
            this.selectedSquadIds.add(id);
          }
          this.render();
        } else if (action === 'select-mode') {
          const m = el.dataset.mode as GameMode;
          if (m) {
            this.selectedMode = m;
            this.render();
          }
        } else if (action === 'deploy-solo') {
          this.callbacks.onDeploySolo(this.selectedMode, this.getSelectedIds());
        } else if (action === 'join-coop') {
          this.callbacks.onJoinCoop(this.coopRoomId, this.selectedMode, this.getSelectedIds());
        } else if (action === 'ready-coop') {
          this.callbacks.onReadyCoop();
        } else if (action === 'watch-tape') {
          this.callbacks.onWatchTape();
        } else if (action === 'close-debrief') {
          this.debrief = null;
          this.callbacks.onCloseDebrief();
        }
      });
    });
  }
}
