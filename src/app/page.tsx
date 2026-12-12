import { CloseCta } from "@/components/site/CloseCta";
import { Footer } from "@/components/site/Footer";
import { Hero } from "@/components/site/Hero";
import { HistorySecrets } from "@/components/site/HistorySecrets";
import { HowItWorks } from "@/components/site/HowItWorks";
import { LocalHosted } from "@/components/site/LocalHosted";
import { Nav } from "@/components/site/Nav";
import { PlainEnglish } from "@/components/site/PlainEnglish";
import { Roadmap } from "@/components/site/Roadmap";
import { RuleFamilies } from "@/components/site/RuleFamilies";
import { VerifiedFix } from "@/components/site/VerifiedFix";

export default function Home() {
  return (
    <>
      <Nav />
      <main id="main" tabIndex={-1}>
        <Hero />
        <RuleFamilies />
        <HistorySecrets />
        <PlainEnglish />
        <VerifiedFix />
        <HowItWorks />
        <LocalHosted />
        <Roadmap />
        <CloseCta />
      </main>
      <Footer />
    </>
  );
}
