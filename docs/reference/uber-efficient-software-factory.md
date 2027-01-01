# Reference: Running a Software Factory Efficiently at Uber Scale

This file is a digest, not the article's text. It paraphrases the article and keeps its numbers. Read the source for the figures and the exact wording.

- Source: <https://www.uber.com/us/en/blog/efficient-software-factory/>
- Author: Uday Kiran Medisetty, Uber. Published 2026-08-27.
- Fetched: 2027-01-01.
- Why it is here: the owner named it on 2027-01-01 as the reference for cutting Churn's cost per task without lowering quality.

The article gives figure values only in captions. Where it gives no number, this digest says so.

## The claim

Rising spend on coding agents is an engineering problem. The article cuts it by removing token use that buys nothing, and not only by lower prices or weaker tools.

Measured from February to August 2026:

- Weekly active users grew 7 times and weekly agent requests 9.4 times.
- With one model held fixed from February to July, the cost of 1,000 model requests fell almost 34% from its peak.
- The cost of a session fell 52% from its June peak.

The article holds one model fixed to separate its own gains from changes of model, adoption and workload. It says that its results are specific to Uber.

## The cost equation

`spend = users × sessions/user × turns/session × requests/turn × tokens/request × price/token`

- The first two terms are adoption. They are meant to grow.
- The three middle terms are the targets: turns in a session, requests in a turn, tokens in a request.
- The last term is the vendor's price. The only choice there is which model serves which work.

## What it measures

Weekly and monthly:

- **Per tool:** cost per user, cost per 1,000 requests, input, output and total tokens per request, cost per 1M tokens, cost per 1,000 sessions, cost per active session hour, prompt cache hit rate.
- **Per model:** cost and its share, requests and their share, cost per 1,000 requests, cost per 1M tokens.
- **Change of cost:** split in turn into adoption, engagement, input workload and output workload, with nothing left unexplained.
- **Per managed agent:** the cost of an outcome (a merged pull request, a review, an alert, a cleanup), a quality signal (revert rate, F1, time to repair) and volume.

## Lever 1: price per token, by choosing the model with a benchmark

For every managed agent:

1. Build a benchmark from the agent's real work.
2. Run it on a harness that serves any model behind one interface.
3. Move to the model that is best on cost per completed task, output quality and reliability together. Repeat, because the best choice changes every few weeks.
4. Work toward routing from what the managed agents show.

Examples:

- **Code review:** a benchmark of real pull requests with known bugs, graded easy, medium and hard. It scores precision, recall and F1, with cost per review, latency, timeouts and noise. Ten model setups were compared. Changing model raised F1 and cut the cost of a review. The article gives no figures.
- **A general benchmark:** thousands of real pull requests from large repositories, used to choose models for all managed agents.
- **Defaults for interactive sessions:** the first model of a session and the model of subagents. The article calls the subagent default its strongest lever. Subagents get a cheaper model, because their tasks have defined inputs. The main model splits the work and judges the results.

## Lever 2: tokens per request

Every turn sends the whole history again, so a smaller request saves on every later turn.

- **Compaction at 400K tokens,** also on models with a 1M window. The article reports a reduction of input tokens per request and gives no figure.
- **Reasoning effort is Medium by default.** Output tokens, reasoning included, cost a multiple of input tokens.
- **Prompt cache lifetime by the gap between turns.** A cache read costs 0.1 times the input price. A write costs 1.25 times for five minutes and 2 times for one hour. Interactive sessions moved to one hour, because people leave a session idle for more than five minutes and the rebuild is paid in full. Subagents keep five minutes, because their tasks are short.
- **Tool schemas out of the context.** A standard MCP setup with over 100 tools added 50K to 70K tokens to every request. The model now runs a shell command that resolves and calls the tool, so no schema enters the context. A tool search loads only the tools that a task needs.
- **Code-mode.** The model writes one script that runs a tool's whole loop and returns only a summary. On five identical SQL queries the tokens per query fell by 55% to 71% for small results, and from 1,431,594 to 900 for a wide table of 50 rows. The article says that bulk workflows save more than 90%.
- **Vendor MCP servers.** One with 49 tools costs about 22K tokens of schema. Two or three of them cost more context than the file being edited. They go through the same shell route, with one skill for each server's common workflows.

## Lever 3: requests per turn, by grounding

An agent that lacks context searches one place after another with a growing context. It fails slowly and at full price. The article calls fuller information at the start its strongest lever against that search.

- Uber built a graph of its systems: 24 million nodes, 80 million edges, from more than 30 internal sources.
- One example, same prompt and model: with the graph, a correct answer in 38 seconds. Without it, a wrong answer after 20 minutes 9 seconds, two subagents and three errors.

## Lever 4: visibility

- A live cost counter in the status line.
- Shared spend tiers with nudges at 50%, 80% and 100% of expected spend, and a manager's sign-off for a higher tier. No hard cap.
- A dashboard that reads all of a user's session traces and flags 16 waste patterns, each with its cost and a remedy. The four it names:
  - A simple session on the strongest model that a cheaper one could serve.
  - A large tool result that stays in the context and is billed on every later turn.
  - A session resumed after a long break, which rebuilds its cache at full price.
  - 100,000 tokens of system instructions and tool definitions before any input.

## Quality guards

- Gains are measured with one model held fixed.
- A cheaper model is accepted only on the benchmark of real work: precision, recall and F1 for review, with latency, timeouts and noise.
- Each managed agent has a quality signal that is watched through every change of model: revert rate, F1 or time to repair.
- The article gives no quality measurement for the Medium effort default, the compaction threshold, the cache lifetimes or code-mode. It claims that quality held overall and shows no metric for that claim.

## Open in the article

- Routing by task is not built. Benchmark coverage is still growing.
- Waste detection runs in batches, not live.
- Recording where a skill fails and updating it from traces is in progress.
- The article names no approach that it tried and dropped.

## What maps to Churn

Churn's workers are managed agents in the article's sense: each role has a fixed job, a fixed brief and a recorded outcome. The article's argument is that such a fleet is cheaper to tune than people's own sessions, because each agent can have its own benchmark and its own model.

| The article | Churn today |
|---|---|
| Cost of an outcome per agent | `churn report`: list price per landing, per role, per model, per harness |
| A benchmark from real work per agent | Scenario sets from real commits exist for four roles (`churn skill-eval`); no run compares models or harnesses |
| The model that is best on cost and quality | Each role names one model; an alternate harness is switched for the whole floor by the owner |
| Cache lifetime by turn gap | `promptCacheTtl` per role |
| Schemas out of the context | Workers carry a trimmed tool list and one docs server |
| Grounding at the start | The curator's draft quotes the files; the planner names them |
| Waste patterns with a cost | `wasteFlags` in `churn report` |
