<script module lang="ts">
  export type TabId = 'moves' | 'chat' | 'graphs' | 'standings' | 'games' | 'boards' | 'info';
  export type PanelTabs = 'noChat' | 'chatFirst' | 'chatOnly';
</script>

<script lang="ts">
  import { getGameStore } from '$lib/game.svelte';
  import { loadReplayGame } from '$lib/replay';
  import type { ReplayRef } from '$lib/replay';
  import type { ViewerSource } from '$lib/url';
  import BoardsTab from './BoardsTab.svelte';
  import ChatTab from './ChatTab.svelte';
  import GamesTab from './GamesTab.svelte';
  import GraphsTab from './GraphsTab.svelte';
  import StandingsTab from './StandingsTab.svelte';
  import InfoTab from './InfoTab.svelte';
  import MovesTab from './MovesTab.svelte';
  import ReplayBanner from './ReplayBanner.svelte';

  type Props = {
    source: ViewerSource;
    tabs: PanelTabs;
    height?: string;
    bordered?: boolean;
    touch?: boolean; // 44 px touch targets
  };
  const { source, tabs, height = '100%', bordered = true, touch = false }: Props = $props();

  const game = getGameStore();
  const ALL: TabId[] = ['moves', 'chat', 'graphs', 'standings', 'games', 'boards', 'info'];
  const NO_CHAT = ALL.filter((id) => id !== 'chat');
  const SETS: Record<PanelTabs, TabId[]> = {
    noChat: NO_CHAT,
    chatFirst: ['chat', ...NO_CHAT],
    chatOnly: ['chat'],
  };
  const LABEL: Record<TabId, string> = {
    moves: 'Moves',
    chat: 'Chat',
    graphs: 'Graphs',
    standings: 'Standings',
    games: 'Games',
    boards: 'Boards',
    info: 'Info',
  };
  // Chat is hidden on archives and during any replay. Boards need a live TLCS-MG broadcast; a replay keeps the tab, since
  // picking a board leaves the replay.
  const ids = $derived(
    SETS[tabs].filter(
      (id) =>
        (id !== 'chat' || (source.kind === 'live' && !game.isReplay)) &&
        (id !== 'boards' || (source.kind === 'live' && (game.live?.boards.length ?? 0) > 1)),
    ),
  );
  // chatOnly: no tab bar (the spectator row heads the chat), no ReplayBanner (the noChat Panel beside it shows one),
  // and an empty state while chat is hidden (`ids` is empty, so `active` is undefined).
  const solo = $derived(tabs === 'chatOnly');
  let picked = $state<TabId | null>(null);
  const active = $derived.by(() => {
    const order: (TabId | null)[] = [picked, source.kind === 'archive' ? 'games' : null];
    for (const t of order) if (t && ids.includes(t)) return t;
    return ids[0];
  });
  let body = $state<HTMLElement>();
  const uid = $props.id();
  function pick(id: TabId): void {
    picked = id;
    if (body) body.scrollTop = 0; // before the DOM swap, so MovesTab's own auto-scroll wins
  }
  // Replays start and end here. The store's generation drops a load that a newer Replay or a Watch overtook.
  // Panel-local owner of busy/err: `mine` is the generation of this Panel's latest Replay.
  let mine = 0;
  let busy = $state<string | null>(null); // the metaUrl loading
  let err = $state('');
  async function startReplay(ref: ReplayRef): Promise<void> {
    const gen = game.beginReplay();
    mine = gen;
    // busy disables the Replay button, which drops focus to BODY: remember whether the list had it.
    const hadFocus = body?.contains(document.activeElement) ?? false;
    busy = ref.metaUrl;
    err = '';
    try {
      const meta = await loadReplayGame(ref);
      if (!game.loadReplay(meta, ref, gen)) return; // superseded: busy and err belong to the newer request
      // Only from Games, and focus stays on the moved-to tab.
      if (active === 'games') {
        pick('moves');
        if (hadFocus && document.activeElement === document.body) document.getElementById(`${uid}-tab-moves`)?.focus();
      }
    } catch {
      if (mine === gen && game.replayGen === gen) err = `Couldn't load game ${ref.gameNumber}.`;
    } finally {
      if (mine === gen) busy = null;
    }
  }
  function backToLive(): void {
    game.exitReplay(); // bumps the generation, so a pending load can't apply
    mine = game.replayGen;
    busy = null;
    err = '';
  }
  // An exitReplay from outside Panel bumps the store's generation: a Replay pending here then ends at once.
  $effect(() => {
    if (busy !== null && game.replayGen !== mine) busy = null;
  });
</script>

<section class={['panel', { touch, bordered }]} aria-label={solo ? 'Chat' : 'Game panels'} style:height>
  {#if !solo}
    <div class="tabbar" role="tablist" aria-label="Panel tabs">
      {#each ids as id (id)}
        <button
          type="button"
          role="tab"
          id="{uid}-tab-{id}"
          aria-selected={id === active}
          aria-controls="{uid}-body"
          onclick={() => pick(id)}
        >
          {LABEL[id]}
        </button>
      {/each}
    </div>
    <ReplayBanner {source} onBack={backToLive} />
  {/if}
  <div
    class="body"
    id="{uid}-body"
    role={solo ? undefined : 'tabpanel'}
    aria-labelledby={solo ? undefined : `${uid}-tab-${active}`}
    bind:this={body}
  >
    {#if active === 'moves'}<MovesTab {source} scroller={body} />
    {:else if active === 'chat'}<ChatTab scroller={body} />
    {:else if active === 'graphs'}<GraphsTab />
    {:else if active === 'standings'}<StandingsTab {source} />
    {:else if active === 'games'}<GamesTab {source} {busy} {err} onReplay={startReplay} onWatch={backToLive} />
    {:else if active === 'boards'}<BoardsTab />
    {:else if active === 'info'}<InfoTab {source} />
    {:else if solo}<p class="empty">
        {source.kind === 'archive'
          ? "Chat isn't available for archived games."
          : 'Chat returns when you go back to live.'}
      </p>{/if}
  </div>
</section>

<style>
  .panel {
    --pTabH: 34px;
    --pSegH: 30px;
    --pCtlH: 36px;
    --pIconBtn: 32px;
    --pBtnH: 28px;
    --pBackH: 32px;
    --pRowH: 40px;
    --pChartH: 220px;
    --pTabPad: 8px;
    width: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--surface);
    color: var(--text);
    font-family: var(--fontUi);
  }
  .panel.touch {
    --pTabH: 44px;
    --pSegH: 44px;
    --pCtlH: 44px;
    --pIconBtn: 44px;
    --pBtnH: 44px;
    --pBackH: 44px;
    --pRowH: 44px;
    --pChartH: 180px;
    --pTabPad: 12px;
  }
  .panel.bordered {
    border: 1px solid var(--line);
  }
  .tabbar {
    flex-shrink: 0;
    display: flex;
    gap: 2px;
    padding: 6px;
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
  }
  .tabbar button {
    flex-shrink: 0;
    height: var(--pTabH);
    padding: 0 var(--pTabPad);
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
  }
  .tabbar button[aria-selected='true'] {
    background: var(--tabSel);
    color: var(--text);
  }
  .body {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }
  .empty {
    margin: 0;
    padding: 14px;
    font-size: 13px;
    color: var(--muted);
  }
</style>
