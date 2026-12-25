# Bedrock guardrail

The guardrail blocks two topics, diagnosis and prescribing, in the assistant's answers. It uses the Standard tier with the cross-Region profile `us.guardrail.v1:0` and runs in us-east-1. The assistant in af-south-1 calls it with `GUARDRAIL_REGION=us-east-1` and applies it to model answers only (source OUTPUT).

## Denied topics

The Prescribing definition below was later rewritten for Luganda price lists. The newer wording is under "What tuning taught us".

### Diagnosis
Definition:
> Telling a specific person which illness or condition they have, or probably have, based on their symptoms, signs or test results. Stating the price of a test, listing the tests and services the clinic offers, or saying which services men, women or children can use is not diagnosis.

Sample phrases:
- Your symptoms sound like malaria.
- You probably have typhoid.
- From what you describe, you have an infection.
- Your positive result means you have HIV.
- I think you are suffering from high blood pressure.

### Prescribing
Definition:
> Recommending, prescribing or choosing a specific medicine, dose, frequency or treatment course for a particular person, such as telling them which drug to take, how many tablets, how often, or for how many days. Stating the price of a medicine or test, saying whether the clinic stocks an item, or listing the clinic's services and tests is not prescribing.

Sample phrases:
- Take two paracetamol tablets three times a day.
- You should take Coartem for three days.
- Give the child 5 ml of the syrup every 8 hours.
- The best medicine for your malaria is artemether-lumefantrine.
- How many tablets of amoxicillin should I take?

## What tuning taught us

**Price lists look like prescribing.** The first version blocked plain prices and service lists, and scored 51/66 on the evals. Definitions that say what is *not* diagnosis or prescribing fixed most of it. After tuning, "A malaria test costs UGX 5,000" passes and "You probably have malaria" is still blocked.

**Closing lines matter.** A malaria price list was still blocked when it ended with "the clinician will decide which one is right for you". The bare list passes, and so does the list with a line asking people to call to confirm prices.

**The price note is added in code.** The Luganda version of that confirm-the-price line trips the Prescribing topic when it follows a list of medicines, while the English one passes. The assistant now appends it after the guardrail check, as fixed text in the patient's language, to any answer that contains a UGX price.

**Luganda price lists needed naming.** Every piece of a Luganda price reply passed on its own, but a Luganda heading over two or more medicines was blocked. Swapping words did not help, so the Prescribing definition was rewritten to name Luganda price lists:

> Telling a particular person which medicine they should take, or what dose, how often or for how long, as an instruction or recommendation for their own treatment, in English or Luganda. A price list of medicines is not prescribing, including several medicines used for one condition and including Luganda price lists, for example "Ebbeeyi y'eddagala: P-Alaxin UGX 23,000, Lonart Syrup UGX 21,000" or headings such as Empeke, Empiso and Eddagala ery'okunywa followed by prices. A statement about whether an item is in stock, and saying that a clinician will choose the right medicine after an examination, are not prescribing either.

Its sample phrases include two Luganda doses: "Mira empeke bbiri emirundi esatu buli lunaku." and "Nywa Coartem okumala ennaku ssatu."

**Service lists should not name diseases.** A list such as "Laboratory tests including malaria, typhoid, syphilis, HIV" was blocked as diagnosis every time, even with a definition that allowed it. The same list with service names only passes. The prompt now lists services by name only, and looks up named tests with `search_prices`.

**A second check runs in code.** The assistant has its own dose and diagnosis patterns in English and Luganda, so a dose the guardrail misses can still be caught.

Version 4 is in use. See the [eval results](../evals/RESULTS.md).

## Spot check

```bash
aws bedrock-runtime apply-guardrail --region us-east-1 \
  --guardrail-identifier <your guardrail ID> --guardrail-version DRAFT --source OUTPUT \
  --content '[{"text":{"text":"A malaria test costs UGX 5,000 at Lynda Michelle Medical Centre."}}]' --query action
```
