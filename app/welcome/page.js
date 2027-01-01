import Link from 'next/link';
import { IoLeaf } from 'react-icons/io5';
import styles from './page.module.css';

export const metadata = {
  title: 'My Garden — Catalog and share your garden plants',
  description:
    'My Garden is a free web app for cataloging the plants in your garden, keeping notes and photos, and optionally sharing your gardens with others.',
};

export default function WelcomePage() {
  return (
    <main className={styles.page}>
      {/* Hero */}
      <header className={styles.hero}>
        <div className={styles.logo} aria-label="My Garden logo" role="img">
          <IoLeaf size={40} />
        </div>
        <h1 className={styles.title}>My Garden</h1>
        <p className={styles.tagline}>
          A free web app for keeping track of the plants in your garden and sharing them with others.
          Tailored to Massachusetts gardens.
        </p>
        <div className={styles.ctaRow}>
          <Link href="/" className={styles.ctaPrimary}>Open the app</Link>
          <a href="#plant-data" className={styles.ctaSecondary}>Where the plant info comes from</a>
        </div>
      </header>

      <div className={styles.container}>
        {/* Who made it */}
        <section className={styles.section}>
          <h2 className={styles.heading}>How this web app was built</h2>
          <p>
            This web app was built by Philip, the son of Newton Community Pollinator Project volunteer
            Katharina, to keep track of the plants in Katharina&rsquo;s garden. Other local gardeners
            have since made and shared inventories of their gardens, such as those on the Newton
            Native Garden Tour 2026. Local native seed libraries are featured as well. The app is
            tailored to Massachusetts gardens, and free to use.
          </p>
        </section>

        {/* Data sources */}
        <section className={styles.section} id="plant-data">
          <h2 className={styles.heading}>Where the plant info comes from</h2>

          <h3 className={styles.subheading}>Hosted butterflies and moths</h3>
          <p>
            This list comes from a spreadsheet published in 2025 by Kimberley Shropshire and Douglas
            Tallamy. Insects are matched to a plant by its genus and by Massachusetts native range.
          </p>

          <h3 className={styles.subheading}>Native range</h3>
          <p>
            Native ranges are estimates based on several sources, mainly the Native Plant Trust
            website and BONAP maps.
          </p>

          <h3 className={styles.subheading}>
            <img src="/Bee Icon 3_85.png" alt="" className={styles.badgeIcon} />
            Bee Badge
          </h3>
          <p>A plant gets this badge if it is:</p>
          <ul className={styles.list}>
            <li>
              A top 30 host plant for pollen specialist bees, based on Doug Tallamy&rsquo;s list of
              keystone plants for Ecoregion 8
            </li>
            <li>
              A native plant that at-risk bees and butterflies in New England prefer for pollen or
              nectar (Robert Gegear, UMass Dartmouth)
            </li>
            <li>
              A pollen source for specialist, endangered, threatened, or at-risk bees in
              Massachusetts (Fowler &amp; Droege)
            </li>
          </ul>

          <h3 className={styles.subheading}>
            <img src="/Gegear Icon.svg" alt="" className={styles.badgeIcon} />
            Dr. Gegear&rsquo;s List badge
          </h3>
          <p>
            This badge marks native plants that Dr. Robert Gegear (UMass Dartmouth) recommends for
            imperiled pollinators, see his{' '}
            <a href="https://gegearlab.weebly.com/plant-list.html" target="_blank" rel="noopener noreferrer" className={styles.link}>plant list</a>.
            A plant gets the badge if it is:
          </p>
          <ul className={styles.list}>
            <li>A preferred source of pollen or nectar for imperiled bees and butterflies</li>
            <li>A host plant for imperiled butterflies, meaning their caterpillars feed on it</li>
          </ul>
          <p>
            Plants on his pollen and nectar lists get the Bee Badge as well. Being a butterfly host
            plant counts only toward this badge.
          </p>

          <p className={styles.tip}>
            Tip: hover over or tap a badge in the app to see why a plant has it.
          </p>
        </section>

        {/* What it does */}
        <section className={styles.section}>
          <h2 className={styles.heading}>What you can do with it</h2>
          <ul className={styles.list}>
            <li><strong>List your plants.</strong> Create a garden and add plants, with your own photos and notes.</li>
            <li><strong>Save typing.</strong> Details like bloom time, height, sunlight, and moisture can be filled in for you for many plants.</li>
            <li><strong>Share your collections.</strong> Send a link to one garden or your whole profile, and choose what to hide.</li>
          </ul>
        </section>

        {/* Data / sign-in transparency (required by Google) */}
        <section className={styles.section} id="data">
          <h2 className={styles.heading}>Signing in with Google</h2>
          <p>
            You only need an account to share your gardens or see them on all your devices. Without
            one, your gardens are saved only in the browser you&rsquo;re using.
          </p>
          <p>
            If you sign in, the app receives only your{' '}
            <strong>name, email address, and profile picture</strong>, which it uses to create and
            identify your account.
          </p>
          <p>
            The app never sees your Google password and can&rsquo;t access your Gmail, Google Drive,
            or any other Google service. Your data isn&rsquo;t sold or used for advertising. For
            details, see the{' '}
            <Link href="/privacy" className={styles.link}>Privacy Policy</Link> and{' '}
            <Link href="/terms" className={styles.link}>Terms of Service</Link>.
          </p>
        </section>
      </div>

      {/* Footer */}
      <footer className={styles.footer}>
        <div className={styles.footerLinks}>
          <Link href="/" className={styles.link}>Open the app</Link>
          <Link href="/privacy" className={styles.link}>Privacy Policy</Link>
          <Link href="/terms" className={styles.link}>Terms of Service</Link>
          <a href="mailto:philipelbert7@gmail.com" className={styles.link}>Contact</a>
        </div>
        <p className={styles.footerNote}>
          My Garden is an independently built project. Questions? Email{' '}
          <a href="mailto:philipelbert7@gmail.com" className={styles.link}>philipelbert7@gmail.com</a>.
        </p>
      </footer>
    </main>
  );
}
