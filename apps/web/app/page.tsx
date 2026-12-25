import { LandingPage } from "@/components/landing-page"
import { FAQ_ENTRIES, SITE } from "@/lib/site"

const structuredData = [
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: SITE.name,
    url: SITE.urlWithSlash,
    description: SITE.description,
    inLanguage: "en",
  },
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: SITE.name,
    alternateName: SITE.tagline,
    applicationCategory: "CommunicationApplication",
    operatingSystem: "Android, iOS, macOS, Windows, Linux",
    url: SITE.urlWithSlash,
    downloadUrl: SITE.repoLinks.releases,
    license: "https://opensource.org/licenses/MIT",
    description: SITE.description,
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
    author: {
      "@type": "Person",
      name: SITE.author,
      email: SITE.email,
      url: SITE.github,
    },
    codeRepository: SITE.github,
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ_ENTRIES.map((entry) => ({
      "@type": "Question",
      name: entry.question,
      acceptedAnswer: {
        "@type": "Answer",
        text: entry.answer,
      },
    })),
  },
]

const jsonLd = JSON.stringify(structuredData).replace(/</g, "\\u003c")

export default function Page() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd }}
      />
      <LandingPage />
    </>
  )
}
