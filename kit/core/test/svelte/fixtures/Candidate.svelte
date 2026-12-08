<script lang="ts">
  let {
    headline,
    supporting,
    catalogName,
    assetUrl,
    count,
    enabled,
  }: {
    headline: string;
    supporting: string;
    catalogName: string;
    assetUrl: string;
    count: number;
    enabled: boolean;
  } = $props();
</script>

<section class="candidate" data-enabled={enabled}>
  <h1>{headline}</h1>
  <p>{supporting}</p>
  <p>{catalogName}</p>
  <img src={assetUrl} alt="" />
  <strong>{count}</strong>
</section>
