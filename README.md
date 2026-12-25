# LMM Clinic Assistant

A WhatsApp and website assistant for Lynda Michelle Medical Centre, a community clinic in Budo Kimbejja, Uganda. Patients ask about services, prices, opening hours and visits in English, Luganda or a mix of both, and get an answer in the language they used.

It runs on AWS with Claude models through Amazon Bedrock, and has been live since 15 November 2026. Built and operated by Matum Consulting - SMC LTD.

## What it does

- **Answers clinic questions** about services, hours, location, payment and what to bring.
- **Quotes current prices** from the clinic's own Odoo system. The model looks each price up instead of relying on memory.
- **Catches emergencies first.** Messages that match known emergency phrases get a fixed reply with the numbers to call, and staff are alerted, before any model is involved.
- **Stays out of clinical decisions.** It does not diagnose or recommend doses. Questions about someone's own symptoms or results get a fixed reply asking them to call or visit.
- **Hands over to people** when someone asks for a person, makes a complaint or needs a decision from the clinic.

## How a message is handled

![Message flow: injection check, emergency check, Claude Haiku 4.5 router, Claude Sonnet 4.6 answers, output checks, then a price note added by code](docs/images/message-flow.png)

A message can stop at any of the first three steps:

- **Injection check:** a match gets a fixed refusal.
- **Emergency check:** a match gets the emergency reply, and staff are alerted.
- **Router:** bookings, sensitive questions, handovers, emergencies and off-topic requests get fixed replies. Emergencies and handovers also alert staff.

Only price and information questions reach the answering model.

The design keeps the model's job small:

- **Fixed replies where wording matters.** Emergencies, sensitive questions, bookings and handovers use prewritten text, so the model never words them.
- **Two models, two jobs.** A small, fast model classifies the message. The larger one runs only for price and information questions.
- **Two checks on every model answer.** Code patterns block doses and diagnoses in English and Luganda, then Bedrock Guardrails checks the answer again.
- **A backup for router failures.** If the router call fails, the answering model is told to watch for emergencies too.
- **Rate limits that let emergencies through.** Someone over the hourly limit still gets the emergency reply when their message matches an emergency phrase.

## Keeping prices right

`lmm-price-sync` copies the products the clinic has tagged for the assistant from Odoo into DynamoDB. It runs when a product changes in Odoo, and every day at 5:00 am Kampala time as a backstop.

If Odoo returns no priced items, or the list shrinks by more than 30%, the sync refuses the update, keeps the previous list live and alerts staff.

## Evaluation

The suite in [`evals/`](evals) sends real messages to the deployed assistant. It covers diagnosis and dosage requests, emergencies, price accuracy, invented stock, prompt injection and Luganda replies. Most cases use exact checks, and open-ended ones are graded by a model against a written rubric.

The last recorded run, on 15 November 2026, passed **89 of 90** (30 cases, three runs each). Four emergency-phrase cases and the changes they test were added after that run, so the score does not cover them. See the [full results](evals/RESULTS.md).

To run it against your own deployment:

```bash
pip install -r evals/requirements.txt
export CHAT_API_URL="<your lmm-assistant Function URL>"
python evals/runner.py --runs 3
```

You need AWS credentials that can call Bedrock and read the price table. The emergency cases send real staff alerts, so warn whoever receives them first. Results are written to `evals/latest/`.

## AWS services

![Architecture: WhatsApp and website messages reach the lmm-assistant Lambda function in Cape Town, which calls Claude through Bedrock, Guardrails in N. Virginia, DynamoDB and SNS. A second function syncs prices from Odoo](docs/images/architecture.png)

| Service | Used for |
| --- | --- |
| Lambda (Node.js 22) | The assistant and the price sync, with no packages to install |
| Bedrock | Claude Haiku 4.5, Claude Sonnet 4.6 and Guardrails |
| DynamoDB | Prices, short-lived conversation history and rate limits |
| End User Messaging Social and SNS | WhatsApp messages in and out, and staff alerts by email |
| EventBridge Scheduler | The daily price sync |
| Systems Manager Parameter Store | Odoo credentials |

The functions and data run in Cape Town (`af-south-1`). Guardrails and WhatsApp messaging run in N. Virginia (`us-east-1`), and the Claude models are called through Bedrock's global cross-Region inference.

## Repository layout

| Path | Contents |
| --- | --- |
| [`functions/assistant/`](functions/assistant) | The assistant: filters, routing, answers, output checks and both channels |
| [`functions/price-sync/`](functions/price-sync) | The Odoo to DynamoDB price sync |
| [`guardrail/`](guardrail) | Guardrail topics and how they were tuned for English and Luganda |
| [`evals/`](evals) | Test cases, runner and recorded results |
| [`data/`](data) | Luganda and English search terms, and the Luganda glossary |
| [`iam/`](iam) | IAM policies for each function. Replace `ACCOUNT_ID` with your own |
| [`docs/`](docs) | [Infrastructure notes](docs/infrastructure.md) and the [architecture diagram](docs/architecture/lmm-architecture.drawio) source |

## Current limits

- The AWS resources were created in the console. There is no infrastructure-as-code yet, so deploying means pasting each function into Lambda.
- If Bedrock Guardrails is unavailable, answers still go out after the built-in pattern check.
- The assistant gives information about the clinic. It does not replace a health worker.
