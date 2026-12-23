/**
 * Handpicked "Featured" garden sections shown on the home page to all users.
 *
 * ─────────────────────────────────────────────────────────────────────────
 *  HOW TO EDIT (developers)
 * ─────────────────────────────────────────────────────────────────────────
 *  • Each entry below is one section on the home page: a `title` (shown as
 *    the section heading) and a `gardenIds` list.
 *  • The display order matches the order of this file — sections top-to-bottom,
 *    and gardens within each section top-to-bottom.
 *  • Remove a garden by deleting its line; remove a section by deleting its
 *    whole `{ ... }` block.
 *  • A section with an empty `gardenIds` list (or whose gardens are all
 *    missing/private) is hidden automatically.
 *  • Add a new section by copying an existing block and giving it a new title.
 *  • Optional `columns` sets how many tiles a section fits per row on wide
 *    screens; omit it to use the default. Narrow screens always show fewer.
 *
 *  A garden's ID is the value in its URL, e.g.
 *    /garden/8f3c...  ->  '8f3c...'
 *  Featured gardens are shown read-only via the /share view, so make sure
 *  the garden is one you're comfortable displaying publicly.
 * ─────────────────────────────────────────────────────────────────────────
 */
export const FEATURED_SECTIONS = [
  {
    title: 'Native Seeds For Winter Sowing',
    gardenIds: [
      'c2816c45-9150-4c12-80c8-aed738faab56', //Native seed workshop
      '206b015a-0495-4f6f-a026-bf94a4df3eb6', //cold spring seed
      'de4f1a6f-aad8-434f-b7da-66d2ac86822e', //newton free library seed collection
    ],
  },
  {
    title: '4th Annual Newton Pollinator Garden Tour (9/19/2026) 12-2 pm',
    gardenIds: [
      'd885a625-939d-4fe7-b793-b254b66ec60b', //mark
      'e62a1492-bed0-48a9-b26c-5176f6c37cba', //henshaw
      '31670b37-2de8-47e5-9d3a-f9814b6b3c4e', //rebecca
    ],
  },
  {
    title: '4th Annual Newton Pollinator Garden Tour (9/19/2026) 2-4 pm',
    columns: 6,
    gardenIds: [
      'd5d47224-dbde-4f61-b395-7515dcd7b512', //newton center oval
      '445e1bbd-9005-4c9b-a67a-fc333f54ebb6', //Lake Avenue
      '0f903fd6-4082-4176-9c8f-0157ee510935', //clark david
      '35fbca93-5928-4ac5-8bae-c990dff42905', //oakland debra
      'b81ebff2-28d7-4f88-8ab4-a53c088779a4', //nuria
      '619f82b6-cb9a-41c8-ba56-939ac0183ae4', //katharina's garden
    ],
  },
    {
    title: 'After Party and Public Gardens',
    gardenIds: [
      '3aee6aae-fbae-4b5a-a23e-c29374b7c9fa', //alan
      'ab38d732-5e58-4398-898c-f4f1e6f185c2', //newton free library
      '9dd8e1a8-25d0-4d05-b0d6-ee25e5631279', //cold spring garden
      '067f05c4-4685-46a5-8c21-e11a6bb79df1', //Peirce
      '988f9091-d56d-4b11-aa8c-a7997ccfb50c', //wellington
    ],
  },
];
