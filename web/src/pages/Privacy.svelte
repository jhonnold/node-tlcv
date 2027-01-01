<script lang="ts">
  import { onMount } from 'svelte';
  import SiteHeader from '../components/SiteHeader.svelte';
  import SiteFooter from '../components/lobby/SiteFooter.svelte';

  onMount(() => {
    document.title = 'Privacy - CCRL Live';
  });
</script>

<!-- Every line here says what the site really does. Change the text together with the code, or with the web server in
     front of the site (docs/deploy.md). -->
<div class="page">
  <SiteHeader />
  <main>
    <h1>Privacy</h1>
    <p>
      You can watch without an account. This site has no ads and no analytics, and it sets no cookies. Your browser
      loads nothing from other sites.
    </p>
    <p>
      Until January 2027 this site used Google Analytics. Its cookies can still be in your browser, but this site no
      longer uses them.
    </p>

    <h2>Your settings</h2>
    <p>
      Your theme, board and sound settings stay in this browser, and so does the name you chat with. You can delete them
      by clearing the data of this site in your browser.
    </p>

    <h2>Your name and your messages</h2>
    <p>
      While you watch a broadcast, other viewers can see your name. It is "Anonymous" until you choose one. The server
      removes it from the list when you leave.
    </p>
    <p>
      When you send a chat message, this site passes it on to the chess server of the broadcast, together with your
      name. Everyone who follows the broadcast can read it, also in other programs. This site can't take a message back.
      It keeps the last 2,000 messages of each broadcast in memory, to show them to new viewers.
    </p>

    <h2>Your IP address</h2>
    <p>
      To stop abuse, the server counts the requests and messages from each IP address. It keeps the counts in memory
      only. When an address goes over a limit, the server writes the address in its log.
    </p>
    <p>
      The web server in front of this site also writes IP addresses in its logs. It can report an address that attacks
      the site to <a href="https://www.crowdsec.net/">CrowdSec</a>, a service that collects such addresses.
    </p>

    <h2>Questions</h2>
    <p><a href="https://github.com/jhonnold/node-tlcv/issues">Open an issue on GitHub</a>. Everyone can read it.</p>
  </main>
  <SiteFooter />
</div>

<style>
  .page {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
  }
  main {
    width: 100%;
    max-width: 704px;
    margin: 0 auto;
    padding: 32px 32px 48px;
    font-size: 15px;
    line-height: 1.6;
  }
  h1 {
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.4;
  }
  h2 {
    margin-top: 28px;
    font-size: 18px;
    font-weight: 700;
  }
  p {
    margin-top: 10px;
  }
  @media (max-width: 767px) {
    main {
      padding: 20px 16px 32px;
    }
    h1 {
      font-size: 24px;
    }
  }
</style>
