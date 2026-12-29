export function CityLoading({ error }: { error?: Error | null }) {
  return (
    <div className="city-loading" role="status">
      <h1>Gamla Stan</h1>
      {error ? (
        <>
          <p>Couldn’t open the city. Check your connection and WebGL support.</p>
          <button type="button" onClick={() => window.location.reload()}>Try again</button>
        </>
      ) : (
        <>
          <p>Loading the streets of Stockholm…</p>
          <div className="city-loading-track" />
        </>
      )}
    </div>
  );
}
