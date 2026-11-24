# Concept Brief: One-Place Platform for Nigerian SMEs

Nov 22, 2026 · @Kelly

## The concept

A single, chat-first home where a Nigerian small business owner builds, hosts and runs their business without switching apps. The owner describes what they need in plain language. The platform builds and hosts their website, keeps a record of every customer, takes and confirms orders, and runs the follow-ups, while the owner approves the important steps.

It is not another set of tools to learn. It sits above the channels and payment rails owners already use (WhatsApp, Instagram, bank transfers, payment providers) and turns them into one place. Generation is the engine: when a business needs something no standard tool covers, the platform builds it on the spot.

## Who it's for

The first customer is a solo or small-team seller who takes orders on Instagram and WhatsApp, such as a fashion, beauty or food business. This is an assumption to confirm, not a finding.

Their day runs across five or six disconnected places: Instagram for visibility, WhatsApp for orders, bank alerts for payment, a notebook for records, and a website that is outdated or missing. They work from a phone, keep records informally, and have no time to learn software.

The pain to solve first is simple: orders and payments get lost between apps, customers are forgotten after one sale, and the website never matches the business.

## Principles

1. **One place, no app-hopping.** If the owner has to open another app to finish a task, the product has failed that task.
2. **Conversation first.** Every action can be done by chatting, on a phone, on a weak connection.
3. **Sit above existing tools.** Payment providers, messaging apps and banks are rails we connect to, not features we rebuild.
4. **The owner approves, the platform does.** Anything involving money or customer messages waits for one tap until trust is earned.
5. **Data comes in by itself.** Orders, payments and conversations create records automatically. The owner never types things in twice.
6. **Build on demand.** A custom page or tool is generated from a description, not requested from a developer.

## Features in version 1

Version 1 covers six jobs, each tied to a moment in Ngozi's week.

| Feature | What the owner gets | Automated by the platform |
| --- | --- | --- |
| Website, built and hosted | A live site on their own domain from one conversation, with products, prices in naira and an order button | Design, hosting, speed, uptime, updates by chat |
| Order intake | Orders from the site, WhatsApp and Instagram land in one list | Confirming details, quoting delivery, sending payment links |
| Payment matching | Each payment tied to its order, with a receipt sent | Matching transfers to orders, flagging unpaid ones |
| Customer records | A profile per customer with contact, history and preferences | Creating and updating records from every order and chat |
| Follow-ups | Prompts such as reorder reminders and unpaid-invoice nudges | Drafting messages; the owner approves with one tap |
| Weekly brief | A short summary of sales, best sellers, unpaid orders and lapsed customers | Collecting the numbers and suggesting the next action |

One more capability runs through all six: describe something custom (a size guide, a booking form, a December sale page) and the platform generates it inside the owner's site.

## The daily loop

The platform works around the clock, and the owner spends a few minutes at the start and end of the day approving what it prepared.

1. **Overnight: orders come in.** Customers order from the site, WhatsApp or Instagram. The platform confirms details, quotes delivery and sends payment links.
2. **Morning: one approval inbox.** The owner sees a short list: payments matched, deliveries to book, follow-ups drafted. Each item takes one tap to approve, edit or skip.
3. **Through the day: the platform handles the routine.** It replies to common questions, updates stock and order status, and updates the customer record after every interaction.
4. **Anytime: the owner asks or instructs by chat.** Examples: "who hasn't paid?", "put 15% off all bags for December", "add a size guide." Changes to the website go live within minutes.
5. **Evening: nudges.** The platform suggests follow-ups to customers who are due a reminder or have gone quiet, and the owner approves the ones they want.
6. **Weekly: the brief.** Sales, best sellers, unpaid orders and lapsed customers, with a suggested next step. This is where research and growth advice come from: the business's own data, not generic tips.

Every turn of the loop adds data, so the next brief and the next follow-up get better.

## What we won't build first

Focus is the product's main protection against becoming another crowded business suite. These are deferred on purpose.

| Not first | Why it waits | When to revisit |
| --- | --- | --- |
| Our own payment processing | Payment providers already do this well; we connect to them | If connection limits block the experience |
| Full accounting and payroll | Heavy, regulated, and not the first pain | After customers ask for it repeatedly |
| Deep inventory and warehouse management | Overbuilt for a solo seller; simple stock counts are enough | When customers outgrow simple counts |
| Staff and multi-location management | Most early customers are one person or a small team | When teams of three or more appear |
| Every industry at once | Automation is only reliable when focused on one segment | After the first segment works |
| A native app on every platform | WhatsApp and a mobile-friendly web app reach owners first | Once usage justifies it |
| Marketplace or discovery for shoppers | A different business with its own cold-start problem | Probably never in the first phase |
| Fully autonomous actions with money or customer messages | Trust must be earned, so approvals stay on first | Per action, once error rates are low |

## How we'd know it works

These are proposed tests to run with the first 100 customers. The thresholds are starting points to adjust, not benchmarks.

- **The one-week test:** an owner runs their business for a full week without opening another business app for orders, payments or customer records.
- **Setup time:** a new owner has a live website and a working order flow in under an hour, with no help.
- **Approval rate:** owners approve most drafted actions unchanged. Frequent edits mean the platform misunderstands the business.
- **Repeat customers:** businesses see more repeat orders from follow-ups than they did before.
- **Return use:** owners open the platform every day without a reminder.
- **Willingness to pay:** owners pay a monthly price they would not cancel if it rose slightly.

## Risks and open questions

None of the technical points below has been verified yet. Each needs checking before committing to a design.

- **Integration access.** What can be automated depends on what payment providers, Meta and banks allow us to connect to. Confirming bank transfers is the most important flow to verify.
- **Platform dependence.** Relying on WhatsApp and Instagram means policy changes from Meta can break core flows.
- **Cost versus price.** AI costs are in dollars while customers pay in naira at low price points. The unit economics need modelling before pricing.
- **Getting data in.** Onboarding must gather records from chats, transfer alerts and notebooks with almost no effort, or the one-place promise fails on day one.
- **Trust.** Mistakes with money or customer messages cost real money. Approvals stay on until the error rate is low.
- **Language and devices.** Pidgin, Yoruba, Hausa and Igbo in the chat layer, and a light experience for low-end phones and costly data.
- **Data protection and records.** Customer data handling must meet Nigerian data protection rules; this needs proper legal review.

Open questions:

- [ ] Which segment is first: fashion, beauty, food, or another?
- [ ] Is the interface WhatsApp-first, an app, or both?
- [ ] What price will the first segment pay each month?
- [ ] Which integrations are available at launch, and which are workarounds?
- [ ] Is the target the owner directly, or the freelancers and agencies who serve them?
