import { createFileRoute, Link } from "@tanstack/react-router";
import {
  LegalDocumentLayout,
  LegalSection,
  LegalSubSection,
  type LegalTocItem,
} from "@/components/legal-document-layout";

const TITLE = "Privacy Policy · selliboo";
const DESC =
  "Selliboo Privacy Policy explaining how Impulse Studio Limited collects, uses, stores, protects, and deletes personal information under the Nigeria Data Protection Act 2023.";

export const Route = createFileRoute("/privacy")({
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
  component: PrivacyPolicyPage,
});

const PRIVACY_TOC: LegalTocItem[] = [
  { id: "introduction", label: "1. Introduction" },
  { id: "identity-data-controller", label: "2. Identity of the Data Controller" },
  { id: "scope-of-policy", label: "3. Scope of This Policy" },
  { id: "categories-of-information", label: "4. Categories of Personal Information We Collect" },
  { id: "sources-of-information", label: "5. Sources of Personal Information" },
  { id: "how-we-use-information", label: "6. How We Use Personal Information" },
  { id: "lawful-basis", label: "7. Lawful Basis for Processing" },
  { id: "tiktok-data-api", label: "8. TikTok Data and API Usage" },
  { id: "meta-platform-data", label: "9. Meta Platform Data" },
  { id: "ai-automated-processing", label: "10. Artificial Intelligence and Automated Processing" },
  { id: "disclosure-sharing", label: "11. Disclosure and Sharing of Information" },
  { id: "service-providers", label: "12. Service Providers" },
  { id: "data-security", label: "13. Data Security" },
  { id: "data-retention", label: "14. Data Retention" },
  { id: "data-deletion-disconnection", label: "15. Data Deletion and Account Disconnection" },
  { id: "international-transfers", label: "16. International Data Transfers" },
  { id: "cookies-technologies", label: "17. Cookies and Similar Technologies" },
  { id: "marketing-communications", label: "18. Marketing Communications" },
  { id: "data-protection-rights", label: "19. Your Data Protection Rights" },
  { id: "childrens-privacy", label: "20. Children’s Privacy" },
  { id: "business-users-responsibilities", label: "21. Business Users’ Responsibilities" },
  { id: "personal-data-breaches", label: "22. Personal Data Breaches" },
  { id: "third-party-websites", label: "23. Third-Party Websites and Services" },
  { id: "complaints-regulators", label: "24. Complaints and Regulatory Authorities" },
  { id: "changes-to-policy", label: "25. Changes to This Privacy Policy" },
  { id: "contact-information", label: "26. Contact Information" },
];

const LAWFUL_BASIS_ROWS: Array<[string, string]> = [
  [
    "Account registration and service delivery",
    "Performance of a contract or requested pre-contractual steps",
  ],
  ["Subscription management", "Performance of a contract and applicable legal obligations"],
  [
    "Optional account connection",
    "User authorization and consent where applicable, together with the relevant service relationship",
  ],
  ["Security and fraud prevention", "Legitimate interests and applicable legal obligations"],
  ["Customer support", "Performance of a contract or legitimate interests"],
  ["Optional marketing communications", "Consent where required"],
  ["Non-essential tracking technologies", "Consent where required"],
  ["Accounting and regulatory records", "Compliance with legal obligations"],
  [
    "Requested AI-assisted functionality",
    "Performance of the requested service or consent, where applicable",
  ],
];

const SERVICE_PROVIDER_ROWS: Array<[string, string]> = [
  ["Supabase", "Database infrastructure, authentication and storage"],
  ["Vercel", "Website and application hosting"],
  ["Google Gemini", "Authorized AI-assisted functionality"],
  ["Paystack", "Payment processing and transaction verification"],
  ["Meta", "Facebook, Instagram, Messenger and WhatsApp integrations"],
  ["TikTok", "Authorized TikTok account and content integrations"],
];

const RETENTION_ROWS: Array<[string, string]> = [
  ["Active account information", "For the account’s lifetime"],
  [
    "Authorized social media data",
    "Only while needed for the approved service and permitted by platform rules",
  ],
  [
    "Customer messages and orders",
    "According to the workspace’s lawful retention requirements and applicable platform restrictions",
  ],
  [
    "Revoked integration credentials",
    "Disabled immediately and securely removed without undue delay",
  ],
  [
    "Deleted account information",
    "Target removal from active systems within 30 days, unless earlier deletion is required",
  ],
  ["Security and diagnostic logs", "Up to 90 days, subject to necessary security investigations"],
  [
    "Backup copies",
    "Up to 90 days through normal backup rotation, subject to applicable deletion obligations",
  ],
  ["Accounting and transaction records", "For the applicable statutory recordkeeping period"],
  [
    "Complaint and support records",
    "Up to 12 months after resolution, unless further retention is justified",
  ],
];

function PrivacyPolicyPage() {
  return (
    <LegalDocumentLayout
      title="SELLIBOO PRIVACY POLICY"
      effectiveDate="12th November 2026"
      lastUpdated="8th November 2026"
      legalEntity="Impulse Studio Limited"
      website="https://selliboo.com.ng"
      toc={PRIVACY_TOC}
      otherDoc={{
        to: "/terms",
        label: "Terms of Service",
        description:
          "Read the terms governing access to and use of Selliboo, integrations, subscriptions, and commerce tools.",
      }}
    >
      <LegalSection id="introduction" heading="1. Introduction">
        <p>
          Impulse Studio Limited, the developer and operator of Selliboo, respects your privacy and
          is committed to the responsible protection and processing of personal information.
        </p>
        <p>
          This Privacy Policy explains how we collect, access, use, disclose, store, protect and
          delete personal information when you visit our website, create an account, connect a
          social media account or use any of our Services.
        </p>
        <p>
          This Policy applies to our websites, web applications, mobile applications where
          available, integrations and associated services.
        </p>
        <p>
          Our privacy practices are governed by applicable data protection legislation, including
          the Nigeria Data Protection Act 2023 and relevant regulatory requirements.
        </p>
      </LegalSection>

      <LegalSection id="identity-data-controller" heading="2. Identity of the Data Controller">
        <p>Selliboo is operated by:</p>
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
            <strong>Privacy Contact:</strong>{" "}
            <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              info@selliboo.com.ng
            </a>
          </p>
        </div>
        <p>
          Impulse Studio Limited acts as a data controller when determining the purposes and means
          of processing information necessary to operate its own business and provide the Services.
        </p>
        <p>
          When processing customer information on behalf of a business using Selliboo, Impulse
          Studio Limited may act as a data processor, while the business determines the purposes and
          lawful basis for processing its customer information.
        </p>
        <p>Our role depends on the circumstances and nature of the processing.</p>
      </LegalSection>

      <LegalSection id="scope-of-policy" heading="3. Scope of This Policy">
        <p>This Privacy Policy applies to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Website visitors.</li>
          <li>Registered Selliboo users.</li>
          <li>Business owners and workspace administrators.</li>
          <li>Authorized employees and team members.</li>
          <li>Social media managers and content creators.</li>
          <li>Individuals interacting with businesses through supported integrations.</li>
          <li>
            Individuals whose information is otherwise lawfully processed through the Services.
          </li>
        </ul>
        <p>
          Third-party platforms and payment providers may separately process personal information
          under their own privacy policies.
        </p>
      </LegalSection>

      <LegalSection
        id="categories-of-information"
        heading="4. Categories of Personal Information We Collect"
      >
        <p>
          The information we process depends on the Services used, permissions granted and
          integrations enabled.
        </p>

        <LegalSubSection heading="4.1 Account Information">
          <p>When creating or managing an account, we may collect:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Full name.</li>
            <li>Email address.</li>
            <li>Telephone number.</li>
            <li>Business name.</li>
            <li>Business contact details.</li>
            <li>Profile photograph.</li>
            <li>Account preferences.</li>
            <li>Authentication information.</li>
            <li>Subscription information.</li>
            <li>Workspace membership and assigned permissions.</li>
          </ul>
        </LegalSubSection>

        <LegalSubSection heading="4.2 Business Information">
          <p>We may process information relating to your business, including:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Business identity and category.</li>
            <li>Product and service descriptions.</li>
            <li>Business address and contact information.</li>
            <li>Business social media accounts.</li>
            <li>Business currency and operating preferences.</li>
            <li>Order and inventory records, where supported.</li>
            <li>Subscription and usage information.</li>
            <li>Team membership.</li>
          </ul>
        </LegalSubSection>

        <LegalSubSection heading="4.3 Social Media Account Information">
          <p>
            When you authorize a supported social media integration, we may receive information such
            as:
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Platform account identifiers.</li>
            <li>Display names and usernames.</li>
            <li>Profile photographs.</li>
            <li>Account type.</li>
            <li>Business or creator account information.</li>
            <li>Authorized profile metadata.</li>
            <li>Connected account permissions.</li>
            <li>Access tokens and token expiry information.</li>
            <li>Authorized content and engagement information.</li>
          </ul>
          <p>
            We access only the categories of information available through the permissions approved
            for the relevant integration.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="4.4 Messages and Conversations">
          <p>Where authorized messaging integrations are enabled, we may process:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Incoming and outgoing messages.</li>
            <li>Conversation and message identifiers.</li>
            <li>Sender and recipient information.</li>
            <li>Customer contact details made available through the integration.</li>
            <li>Message timestamps.</li>
            <li>Delivery and read statuses.</li>
            <li>Supported photographs, documents and other attachments.</li>
            <li>Conversation history available through the applicable API.</li>
          </ul>
          <p>
            Messaging information is processed to provide authorized communication and commerce
            management functionality.
          </p>
          <p>
            Private TikTok messages are not accessed unless the separate Business Messaging API
            permissions and account eligibility requirements have been satisfied.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="4.5 Social Media Content and Engagement">
          <p>Depending on approved platform permissions, we may process:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Videos and photographs selected for publishing.</li>
            <li>Captions and descriptions.</li>
            <li>Content identifiers.</li>
            <li>Publishing dates and status.</li>
            <li>Public comments and replies.</li>
            <li>Authorized brand mentions.</li>
            <li>Engagement counts.</li>
            <li>Content performance statistics.</li>
            <li>Supported audience and account metrics.</li>
          </ul>
          <p>
            We do not obtain unrestricted access to all information held by connected social media
            platforms.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="4.6 Order and Customer Information">
          <p>
            Businesses may provide or generate information necessary to manage sales, including:
          </p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Customer names.</li>
            <li>Telephone numbers and email addresses.</li>
            <li>Delivery information.</li>
            <li>Purchased products or services.</li>
            <li>Order quantities.</li>
            <li>Prices and currency.</li>
            <li>Order references.</li>
            <li>Order status.</li>
            <li>Delivery and fulfillment information.</li>
            <li>Customer communication records.</li>
          </ul>
          <p>
            Businesses are responsible for ensuring that this information is collected and used
            lawfully.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="4.7 Payment Information">
          <p>Where payment integrations are enabled, we may receive:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Transaction references.</li>
            <li>Payment amount and currency.</li>
            <li>Payment status.</li>
            <li>Transaction timestamps.</li>
            <li>Provider transaction identifiers.</li>
            <li>Limited payment method information supplied by the provider.</li>
            <li>Settlement or refund information where authorized.</li>
          </ul>
          <p>
            We do not require your full payment card number, card PIN, bank password or one-time
            payment authentication code to use Selliboo’s ordinary order management functionality.
          </p>
          <p>
            Sensitive payment credentials are intended to be handled directly by the relevant
            payment provider.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="4.8 Technical Information">
          <p>When you access the Services, we may collect technical information such as:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>IP address.</li>
            <li>Device and browser information.</li>
            <li>Operating system.</li>
            <li>Session identifiers.</li>
            <li>Login timestamps.</li>
            <li>Application usage events.</li>
            <li>Security logs.</li>
            <li>Error and diagnostic information.</li>
            <li>Approximate location derived from network information, where necessary.</li>
          </ul>
        </LegalSubSection>

        <LegalSubSection heading="4.9 Support and Correspondence">
          <p>When you contact us, we may retain:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Your name and contact information.</li>
            <li>Support requests.</li>
            <li>Correspondence.</li>
            <li>Feedback.</li>
            <li>Information needed to investigate an issue.</li>
            <li>Records of complaint resolution.</li>
          </ul>
        </LegalSubSection>

        <LegalSubSection heading="4.10 Sensitive Personal Information">
          <p>
            Selliboo is not intended as a repository for sensitive personal information unrelated to
            ordinary business operations.
          </p>
          <p>
            Users should not upload medical information, biometric identifiers, political
            affiliations, religious information or other sensitive information unless its processing
            is necessary, specifically supported and lawful.
          </p>
          <p>
            Where sensitive information is inadvertently included in communications, we will handle
            it according to applicable data protection requirements.
          </p>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="sources-of-information" heading="5. Sources of Personal Information">
        <p>We may obtain personal information:</p>
        <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
          <li>Directly from you during registration or account management.</li>
          <li>From information submitted by authorized business users.</li>
          <li>Through social media platforms you authorize.</li>
          <li>From supported payment service providers.</li>
          <li>Through website and application interactions.</li>
          <li>Through customer support communications.</li>
          <li>From legally authorized third-party services.</li>
        </ol>
        <p>We do not use unauthorized account scraping to obtain private platform information.</p>
      </LegalSection>

      <LegalSection id="how-we-use-information" heading="6. How We Use Personal Information">
        <p>We process information for legitimate and specified purposes, including:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Creating and maintaining user accounts.</li>
          <li>Authenticating users.</li>
          <li>Connecting authorized third-party accounts.</li>
          <li>Managing supported social media content.</li>
          <li>Facilitating authorized customer communications.</li>
          <li>Organizing business orders.</li>
          <li>Generating payment links and verifying supported transaction statuses.</li>
          <li>Providing reporting and analytics.</li>
          <li>Delivering requested AI-assisted features.</li>
          <li>Processing subscriptions.</li>
          <li>Providing customer support.</li>
          <li>Maintaining security and preventing fraud.</li>
          <li>Diagnosing technical problems.</li>
          <li>Complying with legal obligations.</li>
          <li>Responding to valid privacy and regulatory requests.</li>
        </ul>
        <p>
          We do not use connected-platform information for unrelated purposes that are incompatible
          with the permissions granted or the applicable platform’s policies.
        </p>
      </LegalSection>

      <LegalSection id="lawful-basis" heading="7. Lawful Basis for Processing">
        <p>
          We process personal information using appropriate lawful bases under applicable data
          protection law.
        </p>
        <div className="overflow-x-auto rounded-xl border border-[#E5E2F5]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC]">
                <th className="px-4 py-3 font-semibold text-[#16132B]">Purpose</th>
                <th className="px-4 py-3 font-semibold text-[#16132B]">Applicable lawful basis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E2F5] bg-white">
              {LAWFUL_BASIS_ROWS.map(([purpose, basis]) => (
                <tr key={purpose}>
                  <td className="px-4 py-3 align-top font-medium text-[#16132B]">{purpose}</td>
                  <td className="px-4 py-3 align-top text-[#524E6E]">{basis}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Where Selliboo acts as a processor of business customer information, the relevant business
          is responsible for establishing an appropriate lawful basis.
        </p>
        <p>
          An OAuth permission granted on a third-party platform does not, by itself, replace any
          separate legal requirement for a lawful basis or valid consent.
        </p>
        <p>
          Where processing relies on consent, you may withdraw that consent without affecting the
          lawfulness of processing that occurred before withdrawal.
        </p>
      </LegalSection>

      <LegalSection id="tiktok-data-api" heading="8. TikTok Data and API Usage">
        <p>
          Selliboo may integrate with TikTok for Developers and TikTok API for Business to provide
          authorized social media management capabilities.
        </p>

        <LegalSubSection heading="8.1 TikTok Account Authorization">
          <p>
            When you connect TikTok to Selliboo, you are directed through TikTok’s official
            authorization process.
          </p>
          <p>You can review the permissions requested before granting access.</p>
          <p>Selliboo does not require you to disclose your TikTok password directly to us.</p>
        </LegalSubSection>

        <LegalSubSection heading="8.2 TikTok Information We May Access">
          <p>Depending on the approved TikTok scopes and your authorization, we may access:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>TikTok account identifiers, including applicable Open ID or account ID.</li>
            <li>Display name and username.</li>
            <li>Profile photograph.</li>
            <li>Authorized profile and account statistics.</li>
            <li>Authorized video information.</li>
            <li>Video descriptions and publishing status.</li>
            <li>Supported content engagement metrics.</li>
            <li>Supported organic comments, replies and mentions.</li>
            <li>Authorization credentials and token expiry information.</li>
          </ul>
          <p>Only information associated with enabled and approved features is accessed.</p>
        </LegalSubSection>

        <LegalSubSection heading="8.3 TikTok Content Publishing">
          <p>
            Where Content Posting API access is approved, Selliboo may process content you select
            for submission to TikTok.
          </p>
          <p>
            This may include photographs, videos, captions, hashtags, publishing preferences and
            commercial content disclosures.
          </p>
          <p>
            Content is submitted according to the publishing settings and permissions you authorize.
          </p>
          <p>
            TikTok determines final publication availability, visibility, moderation and
            distribution.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="8.4 TikTok Business Messaging">
          <p>
            TikTok Business Messaging is a separate integration requiring appropriate permissions,
            approval and account eligibility.
          </p>
          <p>
            If this functionality becomes available for an authorized account, Selliboo may process
            supported customer conversations for business communication and related authorized
            commerce operations.
          </p>
          <p>
            Until that access is granted, Selliboo will not retrieve or manage private TikTok
            conversations through the other TikTok API products.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="8.5 Restrictions on TikTok Data Usage">
          <p>Selliboo will not:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Sell TikTok user information.</li>
            <li>Rent or trade TikTok user information.</li>
            <li>Use TikTok information for unauthorized advertising.</li>
            <li>Create unauthorized cross-platform behavioral profiles.</li>
            <li>Scrape private TikTok information.</li>
            <li>Circumvent TikTok API restrictions.</li>
            <li>Use TikTok information to train artificial intelligence models.</li>
            <li>Disclose TikTok access credentials to unauthorized parties.</li>
            <li>Use TikTok information for purposes incompatible with the approved integration.</li>
          </ul>
          <p>
            TikTok information is processed solely for authorized functionality and necessary
            support, security and compliance activities, as permitted by TikTok.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="8.6 Revoking TikTok Access">
          <p>
            You can manage or revoke Selliboo’s authorization through TikTok’s account permission
            settings.
          </p>
          <p>
            You may also request disconnection or deletion through our support and privacy contact
            channels.
          </p>
          <p>
            Following revocation, Selliboo will stop authorized access to the disconnected account
            and handle previously obtained information in accordance with applicable TikTok
            requirements and data protection law.
          </p>
          <p>TikTok’s applicable policies are available at:</p>
          <p>
            <a
              href="https://www.tiktok.com/legal"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://www.tiktok.com/legal
            </a>
          </p>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="meta-platform-data" heading="9. Meta Platform Data">
        <p>
          Selliboo may process information obtained through authorized Facebook, Instagram, WhatsApp
          and Messenger integrations.
        </p>
        <p>Depending on granted permissions, such information may include:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Business profile and Page information.</li>
          <li>Social media account identifiers.</li>
          <li>Authorized customer messages.</li>
          <li>Conversation information.</li>
          <li>Supported message attachments.</li>
          <li>Organic comments and replies.</li>
          <li>Authorized published content.</li>
          <li>Supported engagement metrics.</li>
          <li>Message delivery information.</li>
        </ul>
        <p>
          Meta platform information is used to provide authorized social media management, customer
          communication and commerce functionality.
        </p>
        <p>
          Selliboo does not sell Meta platform information or use it to build unauthorized
          advertising profiles.
        </p>
        <p>
          We will not intentionally disclose Meta platform information to third parties except where
          the disclosure is permitted by applicable platform terms, lawful and necessary for an
          authorized purpose.
        </p>
        <p>Users may revoke Selliboo’s access through the relevant Meta account settings.</p>
        <p>
          Information obtained from Meta will be deleted or otherwise handled in accordance with
          applicable platform requirements, including valid user and client deletion requests.
        </p>
      </LegalSection>

      <LegalSection
        id="ai-automated-processing"
        heading="10. Artificial Intelligence and Automated Processing"
      >
        <p>
          Selliboo may provide artificial intelligence-assisted features to help users manage
          routine tasks.
        </p>
        <p>These may include:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Drafting suggested customer responses.</li>
          <li>Preparing follow-up messages.</li>
          <li>Generating social media content ideas.</li>
          <li>Summarizing authorized conversations.</li>
          <li>Extracting relevant order information.</li>
          <li>Providing business insights.</li>
        </ul>
        <p>Only information reasonably necessary for the requested feature should be processed.</p>
        <p>
          Where AI processing involves connected-platform data, processing will be subject to the
          relevant platform’s permissions, data-use restrictions and applicable law.
        </p>
        <p>
          If a platform does not authorize the proposed AI processing, the functionality will not be
          enabled for that platform data.
        </p>
        <p>
          Where permitted external AI service providers are used, they will be subject to
          appropriate contractual, confidentiality and data protection requirements.
        </p>
        <p>
          Selliboo does not use private customer conversations or connected-platform information to
          train general-purpose AI models or authorize third parties to do so.
        </p>
        <p>
          AI-generated suggestions are designed to assist users. They do not replace human judgment.
        </p>
        <p>
          Seller-approved follow-up features require the user to review and authorize the proposed
          message before it is sent.
        </p>
        <p>
          Selliboo is not designed to make solely automated decisions that produce legal or
          similarly significant effects on individuals. Where such processing is introduced,
          appropriate disclosures, safeguards and rights to human review will apply.
        </p>
      </LegalSection>

      <LegalSection id="disclosure-sharing" heading="11. Disclosure and Sharing of Information">
        <p>
          We may disclose personal information to authorized recipients where necessary and lawful.
        </p>
        <p>These recipients may include:</p>

        <LegalSubSection heading="11.1 Technology Service Providers">
          <p>
            Providers supporting application hosting, databases, authentication, storage, security,
            analytics, communications and technical infrastructure.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.2 Connected Social Media Platforms">
          <p>
            TikTok, Meta and other supported platforms may receive information necessary to fulfill
            authorized operations, such as content publication, message delivery and account
            management.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.3 Payment Providers">
          <p>
            Authorized payment providers may process transaction information necessary to generate
            payment links, process payments and return transaction status information.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.4 Artificial Intelligence Providers">
          <p>
            Where permitted, selected AI service providers may process limited information necessary
            to provide requested AI-assisted functionality.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.5 Business Workspace Users">
          <p>
            Authorized workspace owners and team members may access business information according
            to their assigned roles and permissions.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.6 Professional Advisers and Regulators">
          <p>
            Information may be disclosed to professional advisers, auditors, regulators, courts or
            law enforcement authorities where necessary and legally justified.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="11.7 Corporate Transactions">
          <p>
            Information may be transferred in connection with a lawful merger, acquisition or
            corporate restructuring, subject to appropriate data protection safeguards and
            third-party platform transfer restrictions.
          </p>
          <p>Selliboo does not sell personal information.</p>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="service-providers" heading="12. Service Providers">
        <p>
          Depending on the deployed configuration and enabled features, Selliboo may use service
          providers such as:
        </p>
        <div className="overflow-x-auto rounded-xl border border-[#E5E2F5]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC]">
                <th className="px-4 py-3 font-semibold text-[#16132B]">Provider</th>
                <th className="px-4 py-3 font-semibold text-[#16132B]">Potential purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E2F5] bg-white">
              {SERVICE_PROVIDER_ROWS.map(([provider, purpose]) => (
                <tr key={provider}>
                  <td className="px-4 py-3 align-top font-medium text-[#16132B]">{provider}</td>
                  <td className="px-4 py-3 align-top text-[#524E6E]">{purpose}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Only providers actually engaged for the relevant service will receive information, subject
          to applicable permissions and contractual restrictions.
        </p>
        <p>
          We assess service providers as appropriate and require them to process personal
          information consistently with applicable obligations.
        </p>
        <p>
          Connected-platform information will not be transferred to an external service provider
          where the relevant platform prohibits such a transfer.
        </p>
      </LegalSection>

      <LegalSection id="data-security" heading="13. Data Security">
        <p>
          Selliboo is committed to implementing appropriate technical and organizational measures to
          protect personal information against unauthorized access, alteration, disclosure, loss and
          destruction.
        </p>
        <p>Our security programme is designed to include:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Secure encrypted network connections.</li>
          <li>Appropriate encryption of stored credentials.</li>
          <li>Authentication and access controls.</li>
          <li>Workspace-level data isolation.</li>
          <li>Restricted administrative access.</li>
          <li>Secure management of API credentials.</li>
          <li>Monitoring and logging of security events.</li>
          <li>Backup and recovery procedures.</li>
          <li>Vulnerability management.</li>
          <li>Incident response procedures.</li>
          <li>Appropriate confidentiality obligations.</li>
        </ul>
        <p>No internet-based service can guarantee absolute security.</p>
        <p>
          Users must also protect their credentials, manage authorized workspace access and report
          suspected security issues promptly.
        </p>
      </LegalSection>

      <LegalSection id="data-retention" heading="14. Data Retention">
        <p>
          We retain personal information only for as long as necessary to fulfill the purposes for
          which it was collected, comply with applicable obligations and protect legitimate rights.
        </p>
        <p>Our applicable retention schedule is intended to follow these principles:</p>
        <div className="overflow-x-auto rounded-xl border border-[#E5E2F5]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC]">
                <th className="px-4 py-3 font-semibold text-[#16132B]">Data category</th>
                <th className="px-4 py-3 font-semibold text-[#16132B]">Retention period</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E2F5] bg-white">
              {RETENTION_ROWS.map(([category, period]) => (
                <tr key={category}>
                  <td className="px-4 py-3 align-top font-medium text-[#16132B]">{category}</td>
                  <td className="px-4 py-3 align-top text-[#524E6E]">{period}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Where applicable laws or platform policies require shorter retention periods or immediate
          deletion, those requirements take precedence.
        </p>
        <p>
          Information retained for legitimate legal obligations will be restricted to those purposes
          and not reused for unrelated commercial activities.
        </p>
      </LegalSection>

      <LegalSection
        id="data-deletion-disconnection"
        heading="15. Data Deletion and Account Disconnection"
      >
        <p>
          You may request the deletion of personal information held by Selliboo, subject to
          applicable law.
        </p>

        <LegalSubSection heading="15.1 Disconnecting a Social Account">
          <p>To discontinue a connected-platform integration, you may:</p>
          <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
            <li>Revoke Selliboo’s permissions through the relevant social media platform.</li>
            <li>Use the disconnection controls within Selliboo, where available.</li>
            <li>
              Contact{" "}
              <a href="mailto:privacy@selliboo.com.ng" className="text-[#6039F5] hover:underline">
                privacy@selliboo.com.ng
              </a>{" "}
              for assistance.
            </li>
          </ol>
          <p>Disconnection prevents continued authorized access to the relevant account.</p>
        </LegalSubSection>

        <LegalSubSection heading="15.2 Requesting Account or Data Deletion">
          <p>
            You can view step-by-step removal guidance on our{" "}
            <Link to="/data-deletion" className="font-semibold text-[#6039F5] hover:underline">
              Data Deletion Instructions page
            </Link>{" "}
            or delete your Selliboo account immediately using our{" "}
            <Link to="/delete-account" className="font-semibold text-[#6039F5] hover:underline">
              self-service Delete Account page
            </Link>{" "}
            (or from <strong>Settings → Privacy &amp; Compliance</strong> while signed in).
          </p>
          <p>To submit a manual deletion request if you no longer have account access:</p>
          <ol className="list-decimal space-y-1.5 pl-5 tabular-nums">
            <li>
              Send an email to{" "}
              <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
                info@selliboo.com.ng
              </a>
              .
            </li>
            <li>Use the subject line “Selliboo Data Deletion Request.”</li>
            <li>Provide the email address associated with your Selliboo account.</li>
            <li>Identify the connected platform or information you want deleted.</li>
            <li>
              Complete any reasonable identity verification necessary to protect your information.
            </li>
          </ol>
          <p>
            We will confirm receipt of your request and process it without undue delay, within
            applicable legal and platform-specific deadlines.
          </p>
          <p>You will receive confirmation of the outcome.</p>
          <p>
            We may decline or limit a deletion request only where continued retention is legally
            permitted or required. Where appropriate, we will explain the applicable reason.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="15.3 What Happens After Deletion">
          <p>Depending on the request, deletion may include:</p>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Account profile information.</li>
            <li>Connected-platform identifiers.</li>
            <li>Stored authorization credentials.</li>
            <li>Imported platform information.</li>
            <li>Conversation and content information.</li>
            <li>Associated personal records no longer required.</li>
          </ul>
          <p>
            We will take appropriate measures to ensure relevant service providers comply with
            applicable deletion obligations.
          </p>
          <p>
            Information retained under mandatory legal requirements will be securely restricted.
          </p>
          <p>
            Deleting information from Selliboo does not automatically delete original posts,
            messages or account information held independently by TikTok, Meta or another
            third-party platform.
          </p>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="international-transfers" heading="16. International Data Transfers">
        <p>
          Selliboo operates from Nigeria, but certain technology service providers may process or
          store information in other countries.
        </p>
        <p>
          Where personal information is transferred internationally, we will establish an
          appropriate legal basis and safeguards under applicable data protection legislation.
        </p>
        <p>These may include:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Applicable adequacy arrangements.</li>
          <li>Appropriate contractual safeguards.</li>
          <li>Recognized data protection mechanisms.</li>
          <li>Other legally permitted transfer grounds.</li>
        </ul>
        <p>We will assess and document applicable transfer protections as required by law.</p>
        <p>
          You may contact our privacy team for information about the relevant international
          transfers and safeguards.
        </p>
      </LegalSection>

      <LegalSection id="cookies-technologies" heading="17. Cookies and Similar Technologies">
        <p>
          Selliboo may use cookies, local storage and similar technologies to support its website
          and applications.
        </p>

        <LegalSubSection heading="17.1 Essential Technologies">
          <p>
            These technologies support account authentication, security, session management and core
            service functionality.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="17.2 Preference Technologies">
          <p>
            These may remember user preferences, workspace settings and interface configurations.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="17.3 Analytics Technologies">
          <p>
            Where enabled, analytics technologies may help us understand website performance,
            identify technical issues and improve the Services.
          </p>
        </LegalSubSection>

        <LegalSubSection heading="17.4 Marketing Technologies">
          <p>
            If introduced, non-essential marketing or advertising technologies will be disclosed and
            used subject to applicable consent requirements.
          </p>
          <p>
            Connected-platform private messages and restricted platform data will not be used for
            behavioral advertising.
          </p>
          <p>
            Where consent is required, non-essential technologies will remain disabled until consent
            is obtained.
          </p>
          <p>
            Users may manage their preferences through the available consent controls or browser
            settings.
          </p>
        </LegalSubSection>
      </LegalSection>

      <LegalSection id="marketing-communications" heading="18. Marketing Communications">
        <p>
          We may send users information about Selliboo, including product updates, educational
          resources, announcements and offers.
        </p>
        <p>Marketing communications will be sent only where a lawful basis exists.</p>
        <p>
          You can opt out using the unsubscribe mechanism provided or by contacting our privacy
          team.
        </p>
        <p>
          Opting out of marketing does not necessarily prevent essential account, security, billing
          or service-related communications.
        </p>
      </LegalSection>

      <LegalSection id="data-protection-rights" heading="19. Your Data Protection Rights">
        <p>Subject to applicable law, you have the right to:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Obtain information about how your personal information is processed.</li>
          <li>Request access to your personal information.</li>
          <li>Receive a copy of applicable personal information.</li>
          <li>Request correction of inaccurate or incomplete information.</li>
          <li>Request deletion of personal information.</li>
          <li>Request restriction of processing in appropriate circumstances.</li>
          <li>Object to processing based on legitimate interests.</li>
          <li>Object to direct marketing.</li>
          <li>Withdraw consent where processing relies on consent.</li>
          <li>Request data portability where applicable.</li>
          <li>Challenge qualifying solely automated decisions.</li>
          <li>Request human intervention where legally applicable.</li>
          <li>Lodge a complaint with a competent data protection authority.</li>
        </ul>
        <p>To exercise your rights, contact:</p>
        <p>
          <a
            href="mailto:info@selliboo.com.ng"
            className="font-semibold text-[#6039F5] hover:underline"
          >
            info@selliboo.com.ng
          </a>
        </p>
        <p>We may request reasonable information to verify your identity.</p>
        <p>
          Where Selliboo processes your information on behalf of another business, we may refer your
          request to that business and provide appropriate assistance.
        </p>
      </LegalSection>

      <LegalSection id="childrens-privacy" heading="20. Children’s Privacy">
        <p>
          Selliboo’s account and business management Services are intended for individuals aged 18
          years and above.
        </p>
        <p>We do not knowingly allow children to register independently for Selliboo accounts.</p>
        <p>
          Customer communications managed by businesses may contain information relating to minors.
        </p>
        <p>
          Businesses must establish an appropriate lawful basis and obtain parental or guardian
          authorization where required by law.
        </p>
        <p>
          If we become aware that children’s personal information has been processed unlawfully, we
          will take appropriate corrective action, including deletion where necessary.
        </p>
      </LegalSection>

      <LegalSection
        id="business-users-responsibilities"
        heading="21. Business Users’ Responsibilities"
      >
        <p>
          Businesses using Selliboo may act as independent data controllers in relation to their
          customers.
        </p>
        <p>Such businesses are responsible for:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Providing appropriate customer privacy notices.</li>
          <li>Establishing lawful grounds for processing.</li>
          <li>Obtaining required consents.</li>
          <li>Collecting only necessary information.</li>
          <li>Ensuring lawful customer communications.</li>
          <li>Maintaining accurate customer records.</li>
          <li>Managing staff access permissions.</li>
          <li>Responding to customer privacy requests.</li>
          <li>Establishing appropriate retention periods.</li>
          <li>Complying with applicable data protection and platform requirements.</li>
        </ul>
        <p>
          Selliboo will process business customer information according to applicable contractual
          arrangements and lawful instructions.
        </p>
      </LegalSection>

      <LegalSection id="personal-data-breaches" heading="22. Personal Data Breaches">
        <p>
          We maintain procedures intended to identify, investigate and respond to personal data
          breaches.
        </p>
        <p>
          Where a breach affects information processed on behalf of a business, we will notify the
          relevant business without undue delay as required by applicable law and contractual
          arrangements.
        </p>
        <p>
          Where Impulse Studio Limited acts as a controller, we will notify the Nigeria Data
          Protection Commission within 72 hours of becoming aware of a qualifying breach likely to
          result in a risk to individuals’ rights and freedoms.
        </p>
        <p>
          Affected individuals will be notified where the applicable legal risk threshold requires
          notification.
        </p>
        <p>
          We will also comply with relevant third-party platform incident reporting requirements.
        </p>
      </LegalSection>

      <LegalSection id="third-party-websites" heading="23. Third-Party Websites and Services">
        <p>Selliboo may contain links to or integrations with third-party websites and services.</p>
        <p>These services operate under their own privacy policies and terms.</p>
        <p>We encourage users to review the relevant policies, including:</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            TikTok:{" "}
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
            Meta:{" "}
            <a
              href="https://www.facebook.com/privacy/policy/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://www.facebook.com/privacy/policy/
            </a>
          </li>
          <li>
            WhatsApp:{" "}
            <a
              href="https://www.whatsapp.com/legal/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://www.whatsapp.com/legal/
            </a>
          </li>
          <li>
            Paystack:{" "}
            <a
              href="https://paystack.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://paystack.com/privacy
            </a>
          </li>
        </ul>
        <p>
          Selliboo remains responsible for its own processing of information and for applicable
          obligations concerning service providers acting on its behalf.
        </p>
      </LegalSection>

      <LegalSection id="complaints-regulators" heading="24. Complaints and Regulatory Authorities">
        <p>
          If you believe that your personal information has been processed unlawfully or
          inconsistently with this Policy, please contact our privacy team.
        </p>
        <p>
          You also have the right to lodge a complaint with the Nigeria Data Protection Commission.
        </p>
        <div className="space-y-1.5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]/70 p-4 text-sm">
          <p className="font-bold text-[#16132B]">Nigeria Data Protection Commission (NDPC)</p>
          <p>
            <strong>Website:</strong>{" "}
            <a
              href="https://ndpc.gov.ng"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://ndpc.gov.ng
            </a>
          </p>
          <p>
            <strong>Privacy Violation Reporting:</strong>{" "}
            <a
              href="https://services.ndpc.gov.ng/breach/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[#6039F5] hover:underline"
            >
              https://services.ndpc.gov.ng/breach/
            </a>
          </p>
        </div>
        <p>
          You are not required to exhaust our internal complaint procedures before exercising your
          applicable statutory rights.
        </p>
      </LegalSection>

      <LegalSection id="changes-to-policy" heading="25. Changes to This Privacy Policy">
        <p>
          We may update this Privacy Policy to reflect changes to our Services, integrations,
          processing activities, legal obligations or security practices.
        </p>
        <p>The updated Policy will be published on our website with a revised effective date.</p>
        <p>Material changes will be communicated through appropriate channels.</p>
        <p>
          Where a new processing activity requires additional consent, we will obtain that consent
          before commencing the activity.
        </p>
      </LegalSection>

      <LegalSection id="contact-information" heading="26. Contact Information">
        <p>
          For privacy enquiries, account deletion requests, data protection complaints or questions
          concerning this Policy, please contact:
        </p>
        <div className="space-y-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]/70 p-5 text-sm leading-relaxed">
          <p className="font-bold text-[#16132B]">Impulse Studio Limited</p>
          <p>Operator of Selliboo</p>
          <p>
            <strong>Registered Address:</strong> 3, TOSOO STREETADEKOMI STREET, BEHINDE WORU PALACE
            AGUNBELEWO OSUN, OSOGBO, OSUN STATE, NIGERIA
          </p>
          <p>
            <strong>CAC Registration Number:</strong> 9872416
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
            <strong>Privacy and Data Protection:</strong>{" "}
            <a href="mailto:info@selliboo.com.ng" className="text-[#6039F5] hover:underline">
              info@selliboo.com.ng
            </a>
          </p>
          <p>
            <strong>Customer Support:</strong>{" "}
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
