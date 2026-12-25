import together from "./crew/together.webp";

/// The four captains as one picture, for windows too narrow to stand them
/// beside the text (night.css hides it from 1180 px, where crew-scene.ts takes
/// over; `lazy` then keeps the browser from fetching it).
export function CrewTogether() {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="crew-together"
      src={together.src}
      width={together.width}
      height={together.height}
      alt="The Kraked Captains on their wreck: green, blue, red with the squid flag, and purple"
      loading="lazy"
    />
  );
}
