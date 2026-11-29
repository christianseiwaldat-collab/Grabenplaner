# Grabenweg in 3D

The aerial views supplied by the owner guide the footprint, tenancy boundary, façades and exterior layout. The owner supplied the outer dimensions of 62 × 40 m. The model uses an estimated total height of 3.80 m and a concrete ceiling at 3.46 m. The partition position, customer entrance offset and arrangement of the site are estimates.

The owner confirmed solid walls around Foto Lamprechter, an entrance on the parking side and an outward-opening staff door in the recessed wall beside the Lamprechter sign. The marked elevation locates the staff door within that bay. Door dimensions, finish and hinge side are model estimates. The private apron in front of the customer entrance is unstriped asphalt.

The street alignment and surrounding footprints use the existing [OpenStreetMap](https://www.openstreetmap.org/copyright) extract in `public/branch-webgl-map-data.js` (ODbL). The 3D model places independently drawn façades and exterior details along those geometries.

The two edges of the green verge follow the owner's marked overhead view of 29 November 2026, aligned to the corners of the roof. The private asphalt apron reaches its inner edge and connects to the eastern car park. The building-facing edges of the public roads follow the outer line. The shop floor is the height datum, about one metre below the roads. The grading and the connection beyond the eastern edge of the image are estimates. The brown marks locate a tree at the Grabenweg entrance and a row along Amraser-See-Straße. The owner estimated their height at about 10 m; the individual spacings in the row are inferred.

The textures were resized and colour adjusted for WebGL. Tree geometry is procedural with photographic bark and foliage textures. All the following source textures are from Poly Haven under [CC0](https://polyhaven.com/license).

| Local texture | Source |
| --- | --- |
| asphalt.webp | [Asphalt 02](https://polyhaven.com/a/asphalt_02) |
| worn-asphalt.webp | [Worn Asphalt](https://polyhaven.com/a/worn_asphalt) |
| grass.webp | [Grass Ground](https://polyhaven.com/a/grass_ground) |
| concrete.webp | [Concrete Wall 007](https://polyhaven.com/a/concrete_wall_007) |
| bark.webp, leaves.webp | [Tree Small 02](https://polyhaven.com/a/tree_small_02), branch diffuse and leaf diffuse/alpha |

## Parked vehicles

The vehicle meshes are drawn for this scene. The pearl-white Peugeot uses the 2023 2008 GT as its reference, including the 4.30 m length, 1.55 m height, 1.987 m width across the mirrors, black roof and three vertical daytime running lights on each side. [Peugeot model announcement](https://www.media.stellantis.com/de-de/peugeot/press/neuer-peugeot-2008-1-neues-design-und-elektrische-reichweite-ueber-400-km-2)

The three vehicle texture sheets were created with the built-in ImageGen tool, then registered to the meshes and packed locally as 2048 × 1024 WebP atlases. Their alpha channels carry the paint masks used to vary body colours while preserving glass, trim, lamps and wheels.

| Local texture | Vehicle |
| --- | --- |
| [car-peugeot-2008.webp](car-peugeot-2008.webp) | Pearl-white 2008 GT |
| [car-hatchback.webp](car-hatchback.webp) | Five-door compact |
| [car-estate.webp](car-estate.webp) | Estate with roof rails |

<details>
<summary>ImageGen prompts for the three source sheets</summary>

Each generation used this common brief, followed by its vehicle description.

> Use case: product-mockup. A production texture reference atlas for a three-dimensional vehicle in an architectural WebGL scene, square high-resolution canvas. Four complete photorealistic separate views of exactly the same vehicle, on a genuinely transparent background. Three rows only. Row 1 across the full width: large orthographic SIDE PROFILE, nose points LEFT, straightened wheels, wheels perfectly round. Row 2: on the left a symmetrical straight FRONT elevation, on the right a symmetrical straight REAR elevation, both at beltline height. Row 3 across the full width: a completely vertical overhead TOP view, with nose pointing LEFT exactly as in the side view. All views fill their own space with a slim clear margin on every side and separation between rows. All views absolutely square-on and orthographic, zero perspective or three-quarter angle. Whole car including mirrors and tyres visible in every view. Consistent neutral outdoor softbox illumination, subtle natural sky and landscape reflections in glass and lacquer; delicate highlights, deep material detail, sharp panel gaps, headlights and wheel engineering. Physically plausible wheel wells and grille. No ground plane, no drop shadow, captions, grid, loose wheels or props. Do not place labels around the views.

**Peugeot 2008 GT**

> Accurately depict a European 2023 facelift PEUGEOT 2008 GT compact SUV, Okenite pearly white body, contrasting gloss black Black Diamond roof and pillars, black lower cladding and wheel arch extensions, roof rails, dark machine-cut alloy wheels, angular triangular door sculpting. Correct new lion-shield grille badge, widened grille with graduated horizontal inserts, short upper headlights above THREE fine vertical day-running light claws on EACH outer bumper cheek. Dark rear band with PEUGEOT lettering and the 2008 model insignia; three stacked horizontal red LED lines in each rear lamp. White display plates with only "2008".

**Five-door compact**

> A contemporary unbranded European five-door compact hatchback, everyday Golf-class proportions, 4.22 metres long, 1.46 metres high. Smooth pale silver pearl body and matching silver roof, dark rubber windscreen and side window borders, headrests visible behind glass, factory five-pair split-spoke silver alloy wheels, short rear overhang, narrow horizontal headlights and compact red rear lamps, restrained black front grille. Absolutely no marque logo, lettering or identifying registration number, plain European plates.

**Estate**

> An everyday European five-door station wagon with long estate roof, rear cargo side window, straight beltline and slender satin roof rails. Mid-2010s understated design, silver-white metallic lacquer and matching silver roof, dark D pillars, black seals, dark glass with interior visible, roof lip and rear wiper, clean multi-spoke alloy wheels, simple broad horizontal headlamps and wraparound red rear light clusters. No marque logo, lettering or identifying registration number, plain European plates.

</details>
