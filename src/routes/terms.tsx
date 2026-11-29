import { createFileRoute } from "@tanstack/react-router";
import {
  LegalDocumentLayout,
  LegalSection,
  type LegalTocItem,
} from "@/components/legal-document-layout";

const TITLE = "Terms of Service · selliboo";
const DESC =
  "Selliboo Terms of Service governing access to and use of Selliboo, operated by Impulse Studio Limited.";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESC },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESC },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TermsOfServicePage,
});

const TERMS_TOC: LegalTocItem[] = [
  { id: "introduction", label: "1. Introduction" },
  { id: "definitions", label: "2. Definitions" },
  { id: "description-of-services", label: "3. Description of Services" },
  { id: "eligibility", label: "4. Eligibility" },
  { id: "account-registration-security", label: "5. Account Registration and Security" },
  { id: "workspace-ownership", label: "6. Workspace Ownership and Team Access" },
  { id: "third-party-integrations", label: "7. Third-Party Platform Integrations" },
  { id: "tiktok-integration", label: "8. TikTok Integration" },
  { id: "meta-integration", label: "9. Meta Platform Integration" },
  { id: "third-party-authorization", label: "10. Third-Party Authorization and Disconnection" },
  { id: "social-content-management", label: "11. Social Media Content Management" },
  { id: "messaging-communications", label: "12. Messaging and Customer Communications" },
  { id: "ai-features", label: "13. Artificial Intelligence Features" },
  { id: "commerce-orders", label: "14. Commerce and Order Management" },
  { id: "payments-financial-services", label: "15. Payments and Financial Services" },
  { id: "subscriptions-fees", label: "16. Subscription Plans and Fees" },
  { id: "cancellation-refunds", label: "17. Cancellation and Refunds" },
  { id: "acceptable-use", label: "18. Acceptable Use" },
  { id: "intellectual-property", label: "19. Intellectual Property" },
  { id: "user-content-ownership", label: "20. Ownership of User Content" },
  { id: "privacy-data-protection", label: "21. Privacy and Data Protection" },
  { id: "service-availability", label: "22. Service Availability" },
  { id: "beta-features", label: "23. Beta and Experimental Features" },
  { id: "suspension-termination", label: "24. Suspension and Termination" },
  { id: "warranties-limitations", label: "25. Service Warranties and Limitations" },
  { id: "events-outside-control", label: "26. Events Outside Our Control" },
  { id: "complaints-disputes", label: "27. Complaints and Dispute Resolution" },
  { id: "changes-to-terms", label: "28. Changes to These Terms" },
  { id: "general-provisions", label: "29. General Provisions" },
  { id: "contact-information", label: "30. Contact Information" },
];

function TermsOfServicePage() {
  return (
    <LegalDocumentLayout
      title="SELLIBOO TERMS OF SERVICE"
      effectiveDate="12th November 2026"
      lastUpdated="8th November 2026"
      legalEntity="Impulse Studio Limited"
      website="https://selliboo.com.ng"
      toc={TERMS_TOC}
      otherDoc={{
        to: "/privacy",
        label: "Privacy Policy",
        description:
          "Read how Impulse Studio Limited collects, uses, protects, and deletes personal data.",
      }}
    >
      <LegalSection id="introduction" heading="1. Introduction">
        <p>Welcome to Selliboo.</p>
        <p>
          Selliboo is a social media management and commerce software platform developed and
          operated by Impulse Studio Limited, a company registered under the laws of the Federal
          Republic of Nigeria.
        </p>
        <p>
          These Terms of Service govern your access to and use of Selliboo’s website, applications,
          software, integrations, application programming interfaces, artificial intelligence
          features and related services, collectively referred to as the “Services.”
        </p>
        <p>
          By creating an account, accepting these Terms, connecting a third-party account or using
          the Services, you agree to be bound by these Terms and acknowledge our Privacy Policy.
        </p>
        <p>If you do not agree to these Terms, you must discontinue your use of the Services.</p>
      </LegalSection>

      <LegalSection id="definitions" heading="2. Definitions">
        <p>For the purposes of these Terms:</p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Company, We, Us or Our:</strong> Impulse Studio Limited.
          </li>
          <li>
            <strong>Selliboo:</strong> The software platform operated by Impulse Studio Limited.
          </li>
          <li>
            <strong>User, You or Your:</strong> Any individual or organization accessing the
            Services.
          </li>
          <li>
            <strong>Workspace:</strong> A business environment created within Selliboo to manage
            business operations.
          </li>
          <li>
            <strong>Account Owner:</strong> An individual or authorized representative responsible
            for a Selliboo account or workspace.
          </li>
          <li>
            <strong>Authorized User:</strong> An employee, contractor or team member permitted to
            access a workspace.
          </li>
          <li>
            <strong>Connected Platform:</strong> A third-party social media, messaging, payment or
            technology service integrated with Selliboo.
          </li>
          <li>
            <strong>Customer Data:</strong> Information processed on behalf of a business using
            Selliboo.
          </li>
          <li>
            <strong>User Content:</strong> Messages, text, photographs, videos, documents, product
            information and other materials submitted or managed through the Services.
          </li>
          <li>
            <strong>Subscription:</strong> A free or paid service arrangement providing access to
            specified Selliboo functionality.
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="description-of-services" heading="3. Description of Services">
        <p>
          Selliboo is designed to help businesses, entrepreneurs, social media managers and content
          creators manage digital communication and commerce operations from a centralized
          workspace.
        </p>
        <p>
          Depending on your subscription, account eligibility, authorized permissions and feature
          availability, Selliboo may provide:
        </p>
        <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
          <li>Social media account connection and management.</li>
          <li>Unified customer messaging.</li>
          <li>Social media content creation, scheduling and publishing.</li>
          <li>Organic comment management and responses.</li>
          <li>Social media engagement monitoring.</li>
          <li>Account and content analytics.</li>
          <li>Customer relationship management.</li>
          <li>Order creation and management.</li>
          <li>Product and inventory management, where available.</li>
          <li>Payment link generation.</li>
          <li>Payment status verification through supported providers.</li>
          <li>Artificial intelligence-assisted content and response drafting.</li>
          <li>Customer follow-up management.</li>
          <li>Business reporting.</li>
          <li>Team collaboration and workspace management.</li>
        </ol>
        <p>
          Certain features may be unavailable, in development, limited to beta participants or
          subject to third-party approval.
        </p>
        <p>
          A feature described in our documentation or marketing materials is not necessarily
          available to every user or connected account.
        </p>
      </LegalSection>

      <LegalSection id="eligibility" heading="4. Eligibility">
        <p>To create and operate a Selliboo account, you must:</p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Be at least 18 years old and legally capable of entering into a binding agreement.
          </li>
          <li>Provide accurate and complete registration information.</li>
          <li>Have the authority to act on behalf of any organization you represent.</li>
          <li>Have the necessary authorization to connect and manage third-party accounts.</li>
          <li>Comply with applicable laws and third-party platform requirements.</li>
        </ul>
        <p>
          If you register on behalf of a company or organization, you confirm that you have the
          authority to bind that organization to these Terms.
        </p>
        <p>
          We may request additional verification where necessary to protect the Services, comply
          with legal obligations or investigate suspected misuse.
        </p>
      </LegalSection>

      <LegalSection
        id="account-registration-security"
        heading="5. Account Registration and Security"
      >
        <p>
          You are responsible for maintaining the confidentiality of your login credentials and
          protecting access to your account.
        </p>
        <p>You agree to:</p>
        <ul className="list-disc space-y-2 pl-5">
          <li>Provide accurate account information.</li>
          <li>Maintain current contact and business details.</li>
          <li>Use appropriate security measures.</li>
          <li>Restrict workspace access to authorized persons.</li>
          <li>Notify us promptly of suspected unauthorized access.</li>
          <li>Review and manage the permissions granted to team members.</li>
        </ul>
        <p>
          You must not share, sell or transfer your account in a manner that compromises security or
          violates these Terms.
        </p>
        <p>
          You are responsible for activities performed by individuals you authorize to access your
          workspace, subject to applicable law and our own security responsibilities.
        </p>
      </LegalSection>

      <LegalSection id="workspace-ownership" heading="6. Workspace Ownership and Team Access">
        <p>Workspace owners may invite authorized users and assign access permissions.</p>
        <p>
          The workspace owner is responsible for determining which individuals may access business
          conversations, customer records, payment information and other workspace resources.
        </p>
        <p>
          Workspace owners must ensure that their employees and contractors process personal
          information lawfully and maintain appropriate confidentiality.
        </p>
        <p>
          When a team member leaves your organization, you are responsible for removing or updating
          their access permissions.
        </p>
      </LegalSection>

      <LegalSection id="third-party-integrations" heading="7. Third-Party Platform Integrations">
        <p>Selliboo may integrate with third-party services, including:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>TikTok.</li>
          <li>Facebook.</li>
          <li>Instagram.</li>
          <li>WhatsApp.</li>
          <li>Facebook Messenger.</li>
          <li>Payment processing providers.</li>
          <li>Cloud infrastructure providers.</li>
          <li>Artificial intelligence service providers.</li>
        </ul>
        <p>
          Third-party integrations operate through authorized APIs and other approved mechanisms.
        </p>
        <p>
          By connecting an account, you authorize Selliboo to access and process the information and
          perform the operations covered by the permissions you approve.
        </p>
        <p>
          Selliboo will not intentionally access functionality beyond the permissions granted by you
          and the relevant platform.
        </p>
        <p>
          Your use of connected platforms remains subject to their respective terms, policies,
          community standards and developer restrictions.
        </p>
        <p>
          Selliboo is an independently operated software platform. References to third-party brands
          do not imply ownership, sponsorship, partnership or endorsement unless expressly stated
          and authorized.
        </p>
      </LegalSection>

      <LegalSection id="tiktok-integration" heading="8. TikTok Integration">
        <p>
          Where supported and approved, Selliboo may allow eligible TikTok users and businesses to:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Connect their TikTok accounts.</li>
          <li>Retrieve authorized profile and account information.</li>
          <li>Access supported video and content information.</li>
          <li>Prepare, upload or publish authorized content.</li>
          <li>View supported account and content performance metrics.</li>
          <li>Manage eligible public comments and replies.</li>
          <li>Monitor authorized mentions.</li>
          <li>Perform other operations covered by approved TikTok permissions.</li>
        </ul>
        <p>
          TikTok functionality depends on the applicable API product, account type, region,
          authorization scope and approval status.
        </p>
        <p>
          Private messaging functionality requires separate Business Messaging access and will only
          be enabled where Selliboo and the connected account have the necessary approvals.
        </p>
        <p>
          Connecting a TikTok account through Login Kit, Display API, Content Posting API or
          Accounts API does not automatically authorize private message access.
        </p>
        <p>When publishing content through Selliboo, you must:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Own or have permission to use the submitted content.</li>
          <li>Review the destination account, content and applicable publishing settings.</li>
          <li>Comply with TikTok’s copyright and music usage requirements.</li>
          <li>Provide appropriate commercial content disclosures.</li>
          <li>Obtain any necessary permissions from persons appearing in the content.</li>
          <li>Provide any approval or consent required by TikTok before publication.</li>
        </ul>
        <p>
          Content publication remains subject to TikTok’s moderation, account restrictions and
          visibility requirements.
        </p>
        <p>Applicable TikTok policies are available at:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <a
              href="https://www.tiktok.com/legal"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://www.tiktok.com/legal
            </a>
          </li>
          <li>
            <a
              href="https://developers.tiktok.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://developers.tiktok.com/
            </a>
          </li>
          <li>
            <a
              href="https://business-api.tiktok.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://business-api.tiktok.com/
            </a>
          </li>
        </ul>
      </LegalSection>

      <LegalSection id="meta-integration" heading="9. Meta Platform Integration">
        <p>
          Where supported and authorized, Selliboo may connect to Facebook, Instagram, WhatsApp and
          Messenger.
        </p>
        <p>
          Authorized functionality may include account information retrieval, content management,
          business conversations, comments, supported analytics and other approved operations.
        </p>
        <p>
          Users must comply with applicable Meta terms, community standards, messaging requirements
          and commercial policies.
        </p>
        <p>In particular, users must:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Obtain required customer permissions and messaging opt-ins.</li>
          <li>Respect applicable messaging windows and sending restrictions.</li>
          <li>Honor customer requests to stop receiving communications.</li>
          <li>Use approved message templates where required.</li>
          <li>Avoid unsolicited messages and prohibited bulk messaging.</li>
          <li>Avoid distributing unlawful or prohibited products through connected accounts.</li>
        </ul>
        <p>
          Selliboo may restrict operations that exceed authorized permissions or violate applicable
          platform policies.
        </p>
        <p>Third-party messaging charges may apply independently of your Selliboo subscription.</p>
      </LegalSection>

      <LegalSection
        id="third-party-authorization"
        heading="10. Third-Party Authorization and Disconnection"
      >
        <p>
          You may authorize Selliboo to access supported third-party accounts using the relevant
          platform’s official authorization process.
        </p>
        <p>
          You can revoke permissions through the connected platform or through Selliboo’s supported
          account management mechanisms.
        </p>
        <p>
          Revoking authorization may prevent Selliboo from retrieving new information, publishing
          content, receiving messages or performing other connected operations.
        </p>
        <p>
          Previously processed information will be handled in accordance with our Privacy Policy,
          applicable law and the connected platform’s data retention and deletion requirements.
        </p>
      </LegalSection>

      <LegalSection id="social-content-management" heading="11. Social Media Content Management">
        <p>
          You retain responsibility for content submitted, drafted, scheduled or published through
          Selliboo.
        </p>
        <p>You must ensure that such content:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Is accurate and lawful.</li>
          <li>Does not infringe intellectual property rights.</li>
          <li>Does not violate another person’s privacy.</li>
          <li>Does not constitute harassment, fraud or unlawful discrimination.</li>
          <li>Complies with advertising and commercial disclosure requirements.</li>
          <li>Complies with the destination platform’s policies.</li>
        </ul>
        <p>
          Selliboo does not guarantee publication success, content visibility, engagement levels,
          audience growth or commercial performance.
        </p>
        <p>
          Scheduled content may fail or be delayed because of expired permissions, third-party
          outages, moderation, rate limits or technical conditions.
        </p>
      </LegalSection>

      <LegalSection
        id="messaging-communications"
        heading="12. Messaging and Customer Communications"
      >
        <p>
          Selliboo may facilitate communication between businesses and their customers through
          authorized integrations.
        </p>
        <p>
          You are responsible for determining the lawful basis for communicating with customers and
          obtaining any permissions required by applicable law or platform policy.
        </p>
        <p>You must not use Selliboo to send:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Unsolicited bulk messages.</li>
          <li>Fraudulent or deceptive communications.</li>
          <li>Phishing messages.</li>
          <li>Harassing or threatening content.</li>
          <li>Misleading promotions.</li>
          <li>Communications that violate customer preferences or platform restrictions.</li>
        </ul>
        <p>
          Selliboo may limit, suspend or prevent messaging activities that present a security, legal
          or policy risk.
        </p>
      </LegalSection>

      <LegalSection id="ai-features" heading="13. Artificial Intelligence Features">
        <p>Selliboo may provide AI-assisted functionality, including:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Suggested responses.</li>
          <li>Customer follow-up drafts.</li>
          <li>Content ideas and captions.</li>
          <li>Conversation summaries.</li>
          <li>Order information extraction.</li>
          <li>Business insights.</li>
        </ul>
        <p>
          AI-generated information may be inaccurate, incomplete, outdated or unsuitable for a
          particular purpose.
        </p>
        <p>
          You are responsible for reviewing generated outputs before relying on, publishing or
          sending them.
        </p>
        <p>
          Where a feature requires seller approval, customer communications will not be
          intentionally sent without that approval.
        </p>
        <p>
          AI functionality does not constitute legal, financial, accounting or other regulated
          professional advice.
        </p>
        <p>
          Selliboo will only process connected-platform information through AI services where the
          processing is authorized by applicable platform terms, lawful and necessary for the
          requested feature.
        </p>
      </LegalSection>

      <LegalSection id="commerce-orders" heading="14. Commerce and Order Management">
        <p>
          Selliboo provides software tools to assist businesses with organizing customer orders and
          commercial transactions.
        </p>
        <p>
          Unless expressly stated otherwise, Selliboo is not the seller, manufacturer, supplier,
          distributor or delivery agent for products offered by businesses using the Services.
        </p>
        <p>Businesses remain responsible for:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Product descriptions and prices.</li>
          <li>Product quality and safety.</li>
          <li>Inventory availability.</li>
          <li>Order accuracy.</li>
          <li>Applicable taxes.</li>
          <li>Delivery and fulfillment.</li>
          <li>Customer service.</li>
          <li>Refunds and returns.</li>
          <li>Compliance with consumer protection legislation.</li>
        </ul>
        <p>
          An order recorded in Selliboo does not independently establish that a customer has paid or
          that the order has been fulfilled.
        </p>
      </LegalSection>

      <LegalSection id="payments-financial-services" heading="15. Payments and Financial Services">
        <p>
          Selliboo may integrate with licensed or otherwise appropriately authorized third-party
          payment providers to enable payment link creation and transaction status verification.
        </p>
        <p>
          Selliboo is a software service and does not represent itself as a bank or independently
          licensed payment institution.
        </p>
        <p>
          Payment processing, settlement and custody of funds are handled by the applicable payment
          provider under its own terms.
        </p>
        <p>
          Payment confirmation within Selliboo is limited to transaction information available
          through authorized integrations.
        </p>
        <p>
          Selliboo does not guarantee verification of transfers made outside supported payment
          channels.
        </p>
        <p>
          Users are responsible for reviewing transaction details, settlement records, chargebacks
          and discrepancies with the relevant payment provider.
        </p>
        <p>
          Selliboo does not request your bank PIN, card PIN, online banking password or one-time
          authentication codes.
        </p>
      </LegalSection>

      <LegalSection id="subscriptions-fees" heading="16. Subscription Plans and Fees">
        <p>Selliboo may offer free plans, trials and paid subscriptions.</p>
        <p>
          The applicable subscription price, billing frequency, included features, usage limits and
          additional charges will be disclosed before purchase.
        </p>
        <p>By subscribing to a paid plan, you agree to pay the applicable fees.</p>
        <p>
          Where you expressly authorize recurring billing, subscriptions may renew automatically
          until cancelled.
        </p>
        <p>
          Additional usage charges may apply to features such as AI processing, data storage,
          messaging or premium integrations, where disclosed and accepted.
        </p>
        <p>
          Third-party messaging and payment processing charges may be separate from Selliboo fees.
        </p>
        <p>
          We will provide reasonable notice of material subscription price changes before they take
          effect.
        </p>
      </LegalSection>

      <LegalSection id="cancellation-refunds" heading="17. Cancellation and Refunds">
        <p>
          You may cancel a subscription through the available billing controls or by contacting
          customer support.
        </p>
        <p>
          Cancellation will ordinarily prevent subsequent automatic renewal. Access may continue
          until the end of the paid billing period unless otherwise stated.
        </p>
        <p>
          Refund eligibility will depend on the applicable subscription terms, the circumstances of
          the request and mandatory consumer protection rights.
        </p>
        <p>
          Nothing in these Terms excludes any refund, cancellation or other remedy to which you are
          legally entitled.
        </p>
        <p>
          Duplicate charges, unauthorized payments and billing errors should be reported promptly.
        </p>
        <p>
          Refunds relating to purchases from businesses using Selliboo are generally the
          responsibility of the relevant seller and payment provider.
        </p>
      </LegalSection>

      <LegalSection id="acceptable-use" heading="18. Acceptable Use">
        <p>You must not use the Services to:</p>
        <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
          <li>Violate applicable laws or regulations.</li>
          <li>Commit or facilitate fraud.</li>
          <li>Access accounts without authorization.</li>
          <li>Collect personal information unlawfully.</li>
          <li>Conduct unauthorized scraping or surveillance.</li>
          <li>Distribute malware or harmful software.</li>
          <li>Circumvent security controls or API restrictions.</li>
          <li>Manipulate engagement through unauthorized methods.</li>
          <li>Send prohibited automated communications.</li>
          <li>Infringe intellectual property rights.</li>
          <li>Impersonate another person or organization.</li>
          <li>Sell or distribute unlawfully obtained data.</li>
          <li>Facilitate prohibited or illegal commercial transactions.</li>
          <li>Interfere with the security or availability of the Services.</li>
          <li>Resell or sublicense Selliboo access without authorization.</li>
        </ol>
        <p>
          We may investigate suspected violations and take proportionate action to protect users,
          third-party platforms and the integrity of the Services.
        </p>
      </LegalSection>

      <LegalSection id="intellectual-property" heading="19. Intellectual Property">
        <p>
          Selliboo’s software, source code, trademarks, brand identity, design systems,
          documentation and proprietary technology are owned by or licensed to Impulse Studio
          Limited.
        </p>
        <p>
          Subject to these Terms, you receive a limited, non-exclusive, non-transferable and
          revocable right to use the Services for their intended purposes.
        </p>
        <p>
          You may not reproduce, sell, sublicense, commercially redistribute or improperly reverse
          engineer the Services, except where expressly permitted by law.
        </p>
        <p>Third-party trademarks and content remain the property of their respective owners.</p>
      </LegalSection>

      <LegalSection id="user-content-ownership" heading="20. Ownership of User Content">
        <p>You retain whatever ownership rights you hold in your User Content.</p>
        <p>
          You grant Selliboo a limited permission to process, store, reproduce, transmit and display
          such content only as necessary to provide the Services, comply with applicable law and
          fulfill authorized operations.
        </p>
        <p>
          This permission is subject to our Privacy Policy and applicable third-party platform
          restrictions.
        </p>
        <p>
          It does not authorize Selliboo to sell your private communications or use
          connected-platform data for unrelated purposes.
        </p>
        <p>
          You confirm that you have the necessary rights and permissions to submit and manage the
          content you provide.
        </p>
      </LegalSection>

      <LegalSection id="privacy-data-protection" heading="21. Privacy and Data Protection">
        <p>
          Our collection and processing of personal information are governed by the Selliboo Privacy
          Policy.
        </p>
        <p>
          Impulse Studio Limited will comply with applicable data protection obligations, including
          the Nigeria Data Protection Act 2023.
        </p>
        <p>
          Business users must ensure that their collection, use and management of customer
          information through Selliboo complies with applicable laws.
        </p>
        <p>
          Where Selliboo processes customer personal data on behalf of a business, the applicable
          data processing arrangements and responsibilities will govern that processing.
        </p>
      </LegalSection>

      <LegalSection id="service-availability" heading="22. Service Availability">
        <p>We aim to provide reliable Services but cannot guarantee uninterrupted availability.</p>
        <p>
          The Services may be affected by maintenance, technical failures, internet connectivity
          problems, third-party outages, security incidents or circumstances outside our reasonable
          control.
        </p>
        <p>
          We will take reasonable measures to restore affected services and communicate material
          disruptions where appropriate.
        </p>
        <p>
          We may modify, introduce or discontinue features, subject to applicable contractual and
          consumer protection obligations.
        </p>
      </LegalSection>

      <LegalSection id="beta-features" heading="23. Beta and Experimental Features">
        <p>Certain features may be identified as beta, experimental, preview or early access.</p>
        <p>
          Such features may contain errors, have limited functionality or be changed before general
          release.
        </p>
        <p>
          Users should not rely exclusively on experimental features for critical business
          operations.
        </p>
        <p>
          Participation in beta testing does not waive mandatory legal rights or applicable privacy
          protections.
        </p>
      </LegalSection>

      <LegalSection id="suspension-termination" heading="24. Suspension and Termination">
        <p>We may suspend or restrict access where reasonably necessary to address:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Material violations of these Terms.</li>
          <li>Unlawful or fraudulent activity.</li>
          <li>Security threats.</li>
          <li>Unauthorized platform access.</li>
          <li>Serious third-party policy violations.</li>
          <li>Non-payment of disclosed fees.</li>
          <li>Legal or regulatory requirements.</li>
        </ul>
        <p>
          Where appropriate and lawful, we will provide notice and an opportunity to remedy the
          issue.
        </p>
        <p>
          You may terminate your account by contacting support or using the applicable account
          management functionality.
        </p>
        <p>
          Following termination, access to the Services may cease. Data export, retention and
          deletion will be handled according to our Privacy Policy, applicable law and third-party
          obligations.
        </p>
      </LegalSection>

      <LegalSection id="warranties-limitations" heading="25. Service Warranties and Limitations">
        <p>We will provide the Services with reasonable care and skill.</p>
        <p>
          Except as expressly agreed or required by law, we do not guarantee that the Services will
          meet every business requirement or generate any particular financial or commercial result.
        </p>
        <p>
          We are not responsible for independent decisions made by third-party platforms, payment
          providers or merchants, except to the extent that a loss is attributable to our own
          legally actionable conduct.
        </p>
        <p>
          Nothing in these Terms excludes or restricts liability for fraud, misrepresentation,
          negligence, defective performance or any other matter where exclusion or restriction is
          prohibited by law.
        </p>
        <p>Your statutory consumer and data protection rights remain unaffected.</p>
      </LegalSection>

      <LegalSection id="events-outside-control" heading="26. Events Outside Our Control">
        <p>
          Neither party will be responsible for a failure caused by events outside its reasonable
          control to the extent permitted by law.
        </p>
        <p>
          Such events may include natural disasters, widespread telecommunications failures,
          government restrictions and major third-party service disruptions.
        </p>
        <p>
          This provision does not relieve either party of obligations that can reasonably be
          performed or override mandatory legal responsibilities.
        </p>
      </LegalSection>

      <LegalSection id="complaints-disputes" heading="27. Complaints and Dispute Resolution">
        <p>
          If you have a complaint concerning the Services, please contact our customer support team.
        </p>
        <p>
          We encourage parties to attempt an amicable resolution before commencing formal
          proceedings.
        </p>
        <p>These Terms are governed by the laws of the Federal Republic of Nigeria.</p>
        <p>
          Disputes that cannot be resolved amicably may be referred to a court of competent
          jurisdiction in Nigeria, subject to applicable mandatory jurisdiction and consumer
          protection rules.
        </p>
        <p>
          Nothing in these Terms prevents you from contacting the Nigeria Data Protection
          Commission, the Federal Competition and Consumer Protection Commission or another
          competent authority.
        </p>
      </LegalSection>

      <LegalSection id="changes-to-terms" heading="28. Changes to These Terms">
        <p>
          We may update these Terms to reflect changes to the Services, applicable law, business
          operations or third-party platform requirements.
        </p>
        <p>
          Material changes will be communicated through the website, email or in-app notices where
          appropriate.
        </p>
        <p>Updated Terms will specify their effective date.</p>
        <p>
          Where required by law, we will obtain renewed acceptance before applying material changes.
        </p>
      </LegalSection>

      <LegalSection id="general-provisions" heading="29. General Provisions">
        <p>
          If any provision of these Terms is held to be unlawful or unenforceable, the remaining
          provisions will continue to apply to the extent permitted by law.
        </p>
        <p>
          Failure to enforce a provision on one occasion does not constitute a permanent waiver of
          that provision.
        </p>
        <p>Nothing in these Terms overrides mandatory legal protections available to users.</p>
      </LegalSection>

      <LegalSection id="contact-information" heading="30. Contact Information">
        <p>Selliboo is developed and operated by:</p>
        <div className="space-y-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]/70 p-5 text-sm leading-relaxed">
          <p className="font-bold text-[#16132B]">Impulse Studio Limited</p>
          <p>
            <strong>Registered Address:</strong> 3, TOSOO STREETADEKOMI STREET, BEHINDE WORU PALACE
            AGUNBELEWO OSUN, OSOGBO, OSUN STATE, NIGERIA
          </p>
          <p>
            <strong>CAC Registration Number:</strong> 9872416
          </p>
          <p>
            <strong>Country:</strong> Federal Republic of Nigeria
          </p>
          <p>
            <strong>Website:</strong>{" "}
            <a
              href="https://selliboo.com.ng"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://selliboo.com.ng
            </a>
          </p>
          <p>
            <strong>Customer Support:</strong>{" "}
            <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              info@selliboo.com.ng
            </a>
          </p>
          <p>
            <strong>Legal and Privacy Enquiries:</strong>{" "}
            <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              info@selliboo.com.ng
            </a>
          </p>
        </div>
        <p className="text-sm text-[#524E6E]">
          © 2026 Impulse Studio Limited. All rights reserved.
        </p>
      </LegalSection>
    </LegalDocumentLayout>
  );
}
