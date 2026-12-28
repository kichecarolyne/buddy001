(() => {
  const db = () => {
    if (!window.supabaseClient) throw new Error("Supabase is not configured.");
    return window.supabaseClient;
  };

  const params = new URLSearchParams(location.search);
  const setStatus = (element, message, kind) => {
    if (!element) return;
    element.textContent = message;
    element.classList.toggle("error", kind === "error");
    element.classList.toggle("success", kind === "success");
  };

  const getUser = async () => {
    const { data, error } = await db().auth.getUser();
    if (error) throw error;
    if (!data.user) throw new Error("Sign in to use challenges.");
    return data.user;
  };

  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const challengeUrl = id => `/challenges/challenge-details.html?id=${encodeURIComponent(id)}`;
  const isOpen = challenge => {
    const now = Date.now();
    return challenge.status === "active"
      && (!challenge.starts_at || Date.parse(challenge.starts_at) <= now)
      && (!challenge.ends_at || Date.parse(challenge.ends_at) > now);
  };
  const formatDate = value => value
    ? new Date(value).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"})
    : "Anytime";
  const rewardLabel = challenge => `Reward: ${Number(challenge.reward_coins || 0)} Buddy coins.`;
  const getChallenges = async ids => {
    if (!ids.length) return [];
    const { data, error } = await db()
      .from("challenges")
      .select("id,title,description,starts_at,ends_at,reward_coins,status")
      .in("id", ids)
      .order("title");
    if (error) throw error;
    return data || [];
  };

  const renderChallengeCard = (challenge, options) => {
    const card = make("article", "card challenge-card");
    const heading = make("h3");
    const link = make("a", "", challenge.title);
    link.href = challengeUrl(challenge.id);
    heading.append(link);
    const description = make("p", "muted", challenge.description || "No description provided.");
    const dates = make("p", "muted",
      `${challenge.starts_at ? `Starts ${formatDate(challenge.starts_at)}` : "Open now"} · ${challenge.ends_at ? `Ends ${formatDate(challenge.ends_at)}` : "No end date"}`);
    const reward = make("p", "notice", `${rewardLabel(challenge)} Payouts require secure admin approval and are not automatically credited.`);
    const actions = make("div", "row");
    if (options && options.stateLabel) card.append(make("span", "pill", options.stateLabel));
    const detailsLink = make("a", "btn secondary", "View details");
    detailsLink.href = link.href;
    actions.append(detailsLink);

    if (options && options.join) {
      const joinButton = make("button", "btn", "Join challenge");
      joinButton.type = "button";
      joinButton.addEventListener("click", async () => {
        joinButton.disabled = true;
        try {
          await joinChallenge(challenge.id, options.userId);
          setStatus(options.status, `You joined “${challenge.title}”.`, "success");
          await options.refresh();
        } catch (error) {
          setStatus(options.status, error.message || "Could not join this challenge.", "error");
          joinButton.disabled = false;
        }
      });
      actions.append(joinButton);
    }

    if (options && options.manageDraft && challenge.status === "draft") {
      const editLink = make("a", "btn secondary", "Edit draft");
      editLink.href = `/challenges/create-challenge.html?id=${encodeURIComponent(challenge.id)}`;
      const deleteButton = make("button", "btn danger", "Delete draft");
      deleteButton.type = "button";
      deleteButton.addEventListener("click", async () => {
        if (!window.confirm(`Delete the draft “${challenge.title}”? This cannot be undone.`)) return;
        deleteButton.disabled = true;
        try {
          const {data, error} = await db().from("challenges")
            .delete()
            .eq("id", challenge.id)
            .eq("created_by", options.userId)
            .eq("status", "draft")
            .select("id")
            .maybeSingle();
          if (error) throw error;
          if (!data) throw new Error("This draft is no longer available to delete.");
          await options.refresh();
          setStatus(options.status, "Challenge draft deleted.", "success");
        } catch (error) {
          setStatus(options.status, error.message || "Could not delete this draft.", "error");
          deleteButton.disabled = false;
        }
      });
      actions.append(editLink, deleteButton);
    }

    card.append(heading, description, dates, reward, actions);
    return card;
  };

  const joinChallenge = async (challengeId, userId) => {
    const { error } = await db().from("challenge_participants").insert({
      challenge_id: challengeId,
      user_id: userId
    });
    if (error && error.code !== "23505") throw error;
  };

  const initMine = async () => {
    const user = await getUser();
    const mineStatus = document.querySelector("#myChallengesStatus");
    const availableStatus = document.querySelector("#availableChallengesStatus");
    const mineList = document.querySelector("#myChallengesList");
    const availableList = document.querySelector("#availableChallengesList");

    const refresh = async () => {
      mineList.replaceChildren();
      availableList.replaceChildren();
      const { data: participants, error: participantError } = await db()
        .from("challenge_participants")
        .select("challenge_id,joined_at")
        .eq("user_id", user.id)
        .order("joined_at", {ascending: false});
      if (participantError) throw participantError;

      const joinedIds = (participants || []).map(row => row.challenge_id);
      const [joinedChallenges, activeResult, submissionsResult, createdResult] = await Promise.all([
        getChallenges(joinedIds),
        db().from("challenges")
          .select("id,title,description,starts_at,ends_at,reward_coins,status")
          .eq("status", "active")
          .order("title"),
        joinedIds.length
          ? db().from("challenge_submissions")
            .select("challenge_id,review_status")
            .eq("user_id", user.id)
            .in("challenge_id", joinedIds)
          : Promise.resolve({data: [], error: null}),
        db().from("challenges")
          .select("id,title,description,starts_at,ends_at,reward_coins,status")
          .eq("created_by", user.id)
          .in("status", ["active", "closed"])
          .order("title")
      ]);
      if (activeResult.error) throw activeResult.error;
      if (submissionsResult.error) throw submissionsResult.error;
      if (createdResult.error) throw createdResult.error;

      const submittedChallengeIds = new Set((submissionsResult.data || []).map(row => row.challenge_id));
      joinedChallenges.forEach(challenge => {
        const card = renderChallengeCard(challenge);
        const hasSubmitted = submittedChallengeIds.has(challenge.id);
        card.insertBefore(make("p", "muted", `${hasSubmitted ? "Your entry is submitted" : "No entry submitted yet"} · ${isOpen(challenge) ? "Open" : "Closed"}`), card.lastChild);
        mineList.append(card);
      });
      (createdResult.data || []).filter(challenge => !joinedIds.includes(challenge.id)).forEach(challenge => {
        mineList.append(renderChallengeCard(challenge, {stateLabel: "Created by you"}));
      });
      const active = (activeResult.data || []).filter(isOpen);
      active.filter(challenge => !joinedIds.includes(challenge.id)).forEach(challenge => {
        availableList.append(renderChallengeCard(challenge, {
          join: true,
          userId: user.id,
          status: availableStatus,
          refresh
        }));
      });

      setStatus(mineStatus, joinedChallenges.length
        ? `You have joined ${joinedChallenges.length} challenge${joinedChallenges.length === 1 ? "" : "s"}.`
        : "You have not joined a challenge yet.");
      setStatus(availableStatus, active.filter(challenge => !joinedIds.includes(challenge.id)).length
        ? "Select a challenge to see its rules, or join it here."
        : "There are no new active challenges available right now.");
    };

    await refresh();
  };

  const initChallengePage = async mode => {
    const user = await getUser();
    const status = document.querySelector("#challengeStatus");
    const challengeId = params.get("id");
    if (!challengeId) throw new Error("This link is missing the challenge ID.");

    const { data: challenge, error } = await db()
      .from("challenges")
      .select("id,title,description,starts_at,ends_at,reward_coins,proposed_reward_coins,status")
      .eq("id", challengeId)
      .maybeSingle();
    if (error) throw error;
    if (!challenge) throw new Error("This challenge is unavailable.");

    const { data: participant, error: participantError } = await db()
      .from("challenge_participants")
      .select("challenge_id")
      .eq("challenge_id", challenge.id)
      .eq("user_id", user.id)
      .maybeSingle();
    if (participantError) throw participantError;
    const joined = Boolean(participant);
    const open = isOpen(challenge);

    if (mode === "participate") {
      document.querySelector("#participateTitle").textContent = challenge.title;
      document.querySelector("#participateDescription").textContent = challenge.description || "No description provided.";
      document.querySelector("#participateDates").textContent = `${challenge.starts_at ? `Starts ${formatDate(challenge.starts_at)}` : "Open now"} · ${challenge.ends_at ? `Ends ${formatDate(challenge.ends_at)}` : "No end date"}`;
      document.querySelector("#participateReward").textContent = `${rewardLabel(challenge)} Payouts require review and are not automatically credited.`;
      const button = document.querySelector("#joinChallengeButton");
      const formStatus = document.querySelector("#participateStatus");
      button.textContent = joined ? "Already joined" : "Join challenge";
      button.disabled = joined || !open;
      if (!open) setStatus(formStatus, "This challenge is not currently accepting participants.");
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await joinChallenge(challenge.id, user.id);
          location.assign(challengeUrl(challenge.id));
        } catch (error) {
          setStatus(formStatus, error.message || "Could not join this challenge.", "error");
          button.disabled = false;
        }
      });
      return;
    }

    document.querySelector("#challengeDetails").hidden = false;
    document.querySelector("#challengeTitle").textContent = challenge.title;
    document.querySelector("#challengeDescription").textContent = challenge.description || "No description provided.";
    document.querySelector("#challengeDates").textContent = `${challenge.starts_at ? `Starts ${formatDate(challenge.starts_at)}` : "Open now"} · ${challenge.ends_at ? `Ends ${formatDate(challenge.ends_at)}` : "No end date"}`;
    document.querySelector("#challengeState").textContent = open ? "Open" : challenge.status === "closed" ? "Closed" : "Not currently open";
    document.querySelector("#challengeReward").textContent = `${rewardLabel(challenge)} Payouts require secure admin approval and are not automatically credited.`;

    const joinButton = document.querySelector("#joinChallengeButton");
    const submitLink = document.querySelector("#submitChallengeLink");
    const votingLink = document.querySelector("#votingGalleryLink");
    const participateLink = document.querySelector("#participateChallengeLink");
    if (votingLink) votingLink.href = `/challenges/voting-gallery.html?id=${encodeURIComponent(challenge.id)}`;
    if (joined) {
      submitLink.href = `/challenges/submit-challenge.html?id=${encodeURIComponent(challenge.id)}`;
      submitLink.hidden = !open;
      participateLink.href = `/challenges/participate.html?id=${encodeURIComponent(challenge.id)}`;
      participateLink.hidden = false;
    } else {
      joinButton.hidden = !open;
      participateLink.href = `/challenges/participate.html?id=${encodeURIComponent(challenge.id)}`;
      participateLink.hidden = !open;
      joinButton.addEventListener("click", async () => {
        joinButton.disabled = true;
        setStatus(status, "Joining challenge…");
        try {
          await joinChallenge(challenge.id, user.id);
          location.reload();
        } catch (error) {
          setStatus(status, error.message || "Could not join this challenge.", "error");
          joinButton.disabled = false;
        }
      });
    }
    setStatus(status, "");

    if (joined) {
      const section = document.querySelector("#myChallengeSubmissions");
      const list = document.querySelector("#challengeSubmissionList");
      const submissionStatus = document.querySelector("#challengeSubmissionStatus");
      section.hidden = false;
      const { data: submissions, error: submissionsError } = await db()
        .from("challenge_submissions")
        .select("id,caption,review_status,created_at")
        .eq("challenge_id", challenge.id)
        .eq("user_id", user.id)
        .order("created_at", {ascending: false});
      if (submissionsError) throw submissionsError;
      if (!submissions || !submissions.length) {
        setStatus(submissionStatus, "You have not submitted an entry yet.");
      } else {
        setStatus(submissionStatus, `${submissions.length} submission${submissions.length === 1 ? "" : "s"}.`);
        submissions.forEach(submission => {
          const item = make("article", "card");
          item.append(
            make("span", "pill success", "Public gallery entry"),
            make("p", "", submission.caption || "No caption"),
            make("p", "muted", `Submitted ${formatDate(submission.created_at)}. Your entry is visible in the community voting gallery.`),
            (() => { const link = make("a", "btn secondary", "View voting gallery"); link.href = `/challenges/voting-gallery.html?id=${encodeURIComponent(challenge.id)}`; return link; })()
          );
          list.append(item);
        });
      }
    }
  };

  const populateSelect = (select, challenges, selectedId) => {
    select.replaceChildren(new Option("Choose a challenge", ""));
    challenges.forEach(challenge => {
      select.add(new Option(`${challenge.title} — ${Number(challenge.reward_coins || 0)} Buddy coins`, challenge.id));
    });
    if (selectedId && challenges.some(challenge => challenge.id === selectedId)) select.value = selectedId;
    select.disabled = challenges.length === 0;
  };

  const initSubmit = async () => {
    const user = await getUser();
    const form = document.querySelector("#challengeSubmissionForm");
    const status = document.querySelector("#challengeStatus");
    const select = document.querySelector("#challengeId");
    const { data: participation, error: participationError } = await db()
      .from("challenge_participants")
      .select("challenge_id")
      .eq("user_id", user.id);
    if (participationError) throw participationError;
    const joinedIds = (participation || []).map(row => row.challenge_id);
    const challenges = (await getChallenges(joinedIds)).filter(isOpen);
    populateSelect(select, challenges, params.get("id"));
    if (!challenges.length) {
      setStatus(status, "Join an open challenge before submitting an entry.");
      return;
    }

    const submitButton = form.querySelector('button[type="submit"]');
    const { data: existingSubmissions, error: existingError } = await db()
      .from("challenge_submissions")
      .select("challenge_id")
      .eq("user_id", user.id)
      .in("challenge_id", joinedIds);
    if (existingError) throw existingError;
    const submittedChallengeIds = new Set((existingSubmissions || []).map(row => row.challenge_id));
    const updateSubmissionAvailability = () => {
      const alreadySubmitted = submittedChallengeIds.has(select.value);
      submitButton.disabled = alreadySubmitted;
      setStatus(status, alreadySubmitted
        ? "You have already submitted your one entry for this challenge. Each participant may submit only once."
        : "Your submission will be published in the public challenge gallery and can receive community votes.");
    };
    select.addEventListener("change", updateSubmissionAvailability);
    updateSubmissionAvailability();

    const photoInput = document.querySelector("#challengePhotoFile");
    const videoInput = document.querySelector("#challengeVideoFile");
    const fileName = document.querySelector("#challengeFileName");
    photoInput.addEventListener("change", () => {
      if (photoInput.files.length) videoInput.value = "";
      fileName.textContent = photoInput.files[0] ? `Selected photo: ${photoInput.files[0].name}` : "No photo or video selected.";
    });
    videoInput.addEventListener("change", () => {
      if (videoInput.files.length) photoInput.value = "";
      fileName.textContent = videoInput.files[0] ? `Selected video: ${videoInput.files[0].name}` : "No photo or video selected.";
    });

    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      if (submittedChallengeIds.has(select.value)) {
        setStatus(status, "You have already submitted your one entry for this challenge.", "error");
        button.disabled = true;
        return;
      }
      setStatus(status, "Preparing your public challenge entry…");
      const originalButtonText = button.textContent;
      button.textContent = "Please wait…";
      let bucket;
      let path;
      let uploaded = false;
      let inserted = false;
      const withTimeout = (promise, milliseconds, label) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${label} timed out. Check your internet connection and Supabase Storage setup, then try again.`)), milliseconds);
        Promise.resolve(promise).then(
          value => { clearTimeout(timer); resolve(value); },
          error => { clearTimeout(timer); reject(error); }
        );
      });
      try {
        const challenge = challenges.find(row => row.id === select.value);
        if (!challenge) throw new Error("Choose one of your open challenges.");
        const file = (photoInput.files && photoInput.files[0]) || (videoInput.files && videoInput.files[0]);
        if (!file) throw new Error("Choose a photo using Upload a photo, or a video using Upload a video.");
        if (file.size > 50 * 1024 * 1024) throw new Error("Files must be 50 MB or smaller.");

        const extensions = {
          "image/jpeg": "jpg",
          "image/png": "png",
          "image/gif": "gif",
          "image/webp": "webp",
          "video/mp4": "mp4",
          "video/webm": "webm",
          "video/ogg": "ogv",
          "video/quicktime": "mov",
          "video/x-m4v": "m4v"
        };
        const fileExtension = (file.name.split(".").pop() || "").toLowerCase();
        const extension = extensions[file.type] || ({
          jpg: "jpg", jpeg: "jpg", png: "png", gif: "gif", webp: "webp",
          mp4: "mp4", webm: "webm", ogg: "ogv", ogv: "ogv", mov: "mov", m4v: "m4v"
        })[fileExtension];
        if (!extension) throw new Error("Choose a supported photo or video file.");
        const isVideo = ["mp4", "webm", "ogv", "mov", "m4v"].includes(extension);
        if (videoInput.files.length && !isVideo) throw new Error("Choose a supported video file.");
        if (photoInput.files.length && isVideo) throw new Error("Choose an image file in the photo field.");
        const randomId = window.crypto && window.crypto.randomUUID
          ? window.crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        path = `${user.id}/${challenge.id}/${randomId}.${extension}`;
        // Do not call storage.getBucket() from the browser as a preflight check.
        // Bucket metadata visibility can be restricted even when object uploads
        // are permitted. Let the actual upload request report the real error.
        setStatus(status, "Preparing challenge media storage…");
        const bucketName = "buddy-challenge-submissions";
        bucket = db().storage.from(bucketName);
        setStatus(status, `Uploading your challenge ${isVideo ? "video" : "photo"}… This may take a little while.`);
        const { error: uploadError } = await withTimeout(bucket.upload(path, file, {
          contentType: file.type || (isVideo ? "video/mp4" : "image/jpeg"),
          upsert: false
        }), 180000, "File upload");
        if (uploadError) {
          const detail = uploadError.message || "Unknown storage error";
          if (/row-level security|permission denied|not authorized/i.test(detail)) {
            throw new Error(`Supabase blocked the upload: ${detail}. Check the storage policies in database/challenge-submission-storage.sql.`);
          }
          throw new Error(`Upload failed: ${detail}`);
        }
        uploaded = true;

        setStatus(status, "File uploaded. Publishing your entry…");
        const { error: insertError } = await withTimeout(db().from("challenge_submissions").insert({
          challenge_id: challenge.id,
          user_id: user.id,
          storage_path: path,
          caption: document.querySelector("#submissionCaption").value.trim() || null,
          review_status: "approved",
          publish_consent: true,
          visibility: "public"
        }), 30000, "Submission save");
        if (insertError) {
          if (insertError.code === "23505") {
            submittedChallengeIds.add(challenge.id);
            throw new Error("You have already submitted your one entry for this challenge.");
          }
          throw insertError;
        }
        inserted = true;
        submittedChallengeIds.add(challenge.id);
        setStatus(status, "Your entry is now public in the challenge gallery. Opening the challenge…", "success");
        location.assign(challengeUrl(challenge.id));
      } catch (error) {
        let message = error.message || "Could not submit your entry.";
        if (uploaded && !inserted) {
          const { error: cleanupError } = await bucket.remove([path]);
          if (cleanupError) message += ` The uploaded file could not be cleaned up: ${cleanupError.message}`;
        }
        setStatus(status, message, "error");
        button.disabled = submittedChallengeIds.has(select.value);
        button.textContent = originalButtonText;
      }
    });
  };

  const initLeaderboard = async () => {
    const user = await getUser();
    const status = document.querySelector("#leaderboardStatus");
    const list = document.querySelector("#leaderboardList");
    const filter = document.querySelector("#leaderboardChallenge");
    const overallStatus = document.querySelector("#overallLeaderboardStatus");
    const overallList = document.querySelector("#overallLeaderboardList");
    const personal = document.querySelector("#myChallengeRanking");

    const loadOverall = async () => {
      overallList.replaceChildren();
      const { data: rows, error } = await db().rpc("buddy_challenge_overall_leaderboard", { p_limit: 50 });
      if (error) throw error;
      const entries = rows || [];
      const mine = entries.find(row => row.user_id === user.id);
      if (mine) {
        personal.replaceChildren();
        personal.append(
          make("strong", "", `Your overall position: #${mine.member_rank}`),
          make("p", "muted",
            `${Number(mine.total_points).toLocaleString()} points · ${Number(mine.challenge_wins)} wins · ${Number(mine.total_votes).toLocaleString()} votes received · ${Number(mine.rewards_earned).toLocaleString()} Buddy Coins earned`)
        );
      } else {
        personal.textContent = "Your personal ranking will appear after you receive votes on an approved public entry in a finalized challenge.";
      }

      const topRows = entries.filter(row => Number(row.member_rank) <= 50);
      if (!topRows.length) {
        setStatus(overallStatus, "No finalized challenge results are available yet. Rankings will appear after the Buddy owner finalizes a challenge.");
        return;
      }
      topRows.forEach(row => {
        const item = make("article", "card row between");
        const identity = make("div");
        identity.append(
          make("strong", "", `#${row.member_rank} ${row.full_name || row.username || "Buddy member"}${row.user_id === user.id ? " · YOU" : ""}`),
          make("p", "muted",
            `${Number(row.challenge_wins)} wins · ${Number(row.total_votes).toLocaleString()} votes · ${Number(row.rewards_earned).toLocaleString()} BC earned`)
        );
        item.append(identity, make("span", "pill success", `${Number(row.total_points).toLocaleString()} pts`));
        overallList.append(item);
      });
      setStatus(overallStatus, "Showing the top 50 members. Your personal rank is shown above even if you are outside the top 50.");
    };

    const { data: challenges, error: challengeError } = await db().from("challenges")
      .select("id,title,reward_coins,proposed_reward_coins,status")
      .in("status", ["active", "closed"]).order("title");
    if (challengeError) throw challengeError;
    (challenges || []).forEach(challenge => filter.add(new Option(challenge.title, challenge.id)));
    await loadOverall();

    if (!challenges?.length) {
      setStatus(status, "No active or closed challenges are available yet.");
      return;
    }
    const load = async () => {
      list.replaceChildren();
      const challengeId = filter.value || challenges[0].id;
      const { error: windowError } = await db().rpc("buddy_ensure_challenge_voting_window", { p_challenge_id: challengeId });
      if (windowError) throw windowError;
      const { data: rows, error } = await db().rpc("buddy_challenge_voting_gallery", {p_challenge_id: challengeId});
      if (error) throw error;
      if (!rows?.length) {
        setStatus(status, "No public entries are available for this challenge yet.");
        return;
      }
      const userIds = [...new Set(rows.map(row => row.submitter_id))];
      const { data: profiles, error: profileError } = await db().from("profiles")
        .select("id,username,full_name").in("id", userIds);
      if (profileError) throw profileError;
      const names = new Map((profiles || []).map(profile => [profile.id, profile.full_name || profile.username || "Buddy member"]));
      rows.forEach((entry, index) => {
        const item = make("article", "card row between");
        const label = entry.submission_id === rows[0].winner_submission_id ? " · WINNER" : "";
        item.append(
          make("strong", "", `#${index + 1} ${names.get(entry.submitter_id) || "Buddy member"}${label}`),
          make("span", "pill", `${Number(entry.vote_count)} votes`),
          make("span", Number(entry.vote_count) >= 100 ? "pill success" : "pill", Number(entry.vote_count) >= 100 ? "Prize-qualified" : `${Math.max(0, 100 - Number(entry.vote_count))} more votes to qualify`)
        );
        list.append(item);
      });
      const gallery = make("a", "btn secondary", "Open voting gallery");
      gallery.href = `/challenges/voting-gallery.html?id=${encodeURIComponent(challengeId)}`;
      list.append(gallery);
      setStatus(status, "Ranked by unique valid community votes. Each participant may submit one public entry per challenge. An entry needs at least 100 valid votes to qualify for a prize. Ties are resolved by earliest submission.");
    };
    filter.addEventListener("change", () => load().catch(error => setStatus(status, error.message, "error")));
    await load();
  };

  const initVotingGallery = async () => {
    const user = await getUser();
    const status = document.querySelector("#votingStatus");
    const list = document.querySelector("#votingGallery");
    const title = document.querySelector("#votingChallengeTitle");
    const timing = document.querySelector("#votingTiming");
    const winnerPanel = document.querySelector("#votingWinner");
    const finalizeButton = document.querySelector("#finalizeChallengeWinner");
    const refundButton = document.querySelector("#refundChallengeEscrow");
    const challengeId = params.get("id");
    const allChallenges = !challengeId;

    const load = async () => {
      list.replaceChildren();
      let rows = [];
      if (allChallenges) {
        const { data: challenges, error: challengesError } = await db()
          .from("challenges").select("id,title");
        if (challengesError) throw challengesError;
        for (const challenge of (challenges || [])) {
          const { error: windowError } = await db().rpc("buddy_ensure_challenge_voting_window", {
            p_challenge_id: challenge.id
          });
          if (windowError) throw windowError;
          const { data, error } = await db().rpc("buddy_challenge_voting_gallery", {
            p_challenge_id: challenge.id
          });
          if (error) throw error;
          (data || []).forEach(row => rows.push({...row, challenge_id: challenge.id}));
        }
        rows.sort((a, b) => Number(b.vote_count) - Number(a.vote_count)
          || new Date(a.submitted_at) - new Date(b.submitted_at));
        title.textContent = "All challenge submissions";
        timing.textContent = "Public, approved submissions from every challenge. Votes are counted separately within each challenge.";
      } else {
        const { error: windowError } = await db().rpc("buddy_ensure_challenge_voting_window", {
          p_challenge_id: challengeId
        });
        if (windowError) throw windowError;
        const { data, error } = await db().rpc("buddy_challenge_voting_gallery", {
          p_challenge_id: challengeId
        });
        if (error) throw error;
        rows = (data || []).map(row => ({...row, challenge_id: challengeId}));
      }
      if (!rows.length) {
        setStatus(status, allChallenges
          ? "There are no public, approved challenge submissions yet."
          : "No public entries have been submitted for this challenge yet. The owner may refund the funded prize after the challenge voting window if no eligible entry is available.");
        const { data: emptyRole } = allChallenges ? {data: null} : await db().rpc("buddy_my_admin_role");
        const challengeInfo = allChallenges ? {data: null, error: true} : await db().from("challenges").select("ends_at").eq("id", challengeId).maybeSingle();
        const canRefundEmpty = !allChallenges && emptyRole === "owner" && !challengeInfo.error && challengeInfo.data?.ends_at && Date.now() >= Date.parse(challengeInfo.data.ends_at) + 9 * 24 * 60 * 60 * 1000;
        if (refundButton) refundButton.hidden = !canRefundEmpty;
        if (finalizeButton) finalizeButton.hidden = true;
        return;
      }
      if (!allChallenges) title.textContent = rows[0].challenge_title;
      const starts = rows[0].voting_starts_at;
      const ends = rows[0].voting_ends_at;
      const open = Boolean(rows[0].voting_open);
      if (!allChallenges) timing.textContent = starts && ends
        ? `Voting ${open ? "is open" : Date.now() < Date.parse(starts) ? "opens" : "closed"}. ${formatDate(starts)} – ${formatDate(ends)}. Minimum qualifying total: 100 valid votes. ${Date.parse(ends) > Date.parse(starts) + 7 * 86400000 ? "The one-time 48-hour extension is in effect." : ""}`
        : "Voting dates are not configured. The challenge needs an end date.";
      if (allChallenges) winnerPanel.hidden = true;
      const winnerId = rows[0].winner_submission_id;
      if (winnerId) {
        const winner = rows.find(row => row.submission_id === winnerId);
        winnerPanel.hidden = false;
        winnerPanel.textContent = winner
          ? `Winner announced: ${winner.submitter_id === user.id ? "You" : "the winning member"} · ${winner.vote_count} valid votes.`
          : "The challenge winner has been announced.";
      } else {
        winnerPanel.hidden = true;
      }

      const userIds = [...new Set(rows.map(row => row.submitter_id))];
      const submissionIds = rows.map(row => row.submission_id);
      const [profileResult, likeResult, commentResult] = await Promise.all([
        db().from("profiles").select("id,full_name,username").in("id", userIds),
        db().from("challenge_submission_likes").select("submission_id,user_id").in("submission_id", submissionIds),
        db().from("challenge_submission_comments").select("id,submission_id,user_id,body,created_at").in("submission_id", submissionIds).order("created_at", {ascending: true})
      ]);
      if (profileResult.error) throw profileResult.error;
      if (likeResult.error) throw likeResult.error;
      if (commentResult.error) throw commentResult.error;
      const allCommentUserIds = [...new Set((commentResult.data || []).map(comment => comment.user_id))];
      const extraIds = allCommentUserIds.filter(id => !userIds.includes(id));
      let extraProfiles = [];
      if (extraIds.length) {
        const {data, error} = await db().from("profiles").select("id,full_name,username").in("id", extraIds);
        if (error) throw error;
        extraProfiles = data || [];
      }
      const names = new Map([...(profileResult.data || []), ...extraProfiles].map(profile => [
        profile.id, profile.full_name || profile.username || "Buddy member"
      ]));
      const likesBySubmission = new Map();
      const myLikes = new Set();
      (likeResult.data || []).forEach(like => {
        likesBySubmission.set(like.submission_id, (likesBySubmission.get(like.submission_id) || 0) + 1);
        if (like.user_id === user.id) myLikes.add(like.submission_id);
      });
      const commentsBySubmission = new Map();
      (commentResult.data || []).forEach(comment => {
        if (!commentsBySubmission.has(comment.submission_id)) commentsBySubmission.set(comment.submission_id, []);
        commentsBySubmission.get(comment.submission_id).push(comment);
      });
      if (winnerId && !allChallenges) {
        const winningEntry = rows.find(row => row.submission_id === winnerId);
        winnerPanel.textContent = winningEntry
          ? `Winner announced: ${names.get(winningEntry.submitter_id) || "Buddy member"} · ${winningEntry.vote_count} valid votes.`
          : "The challenge winner has been announced.";
      }

      for (const [index, row] of rows.entries()) {
        const card = make("article", "card challenge-entry-card");
        card.id = `submission-${row.submission_id}`;
        const heading = make("h3", "", `${index + 1}. ${names.get(row.submitter_id) || "Buddy member"}`);
        if (allChallenges) card.append(make("p", "pill", row.challenge_title || "Challenge"));
        const caption = make("p", "muted", row.caption || "Challenge entry");
        const voteCount = make("p", "notice", `${Number(row.vote_count)} valid vote${Number(row.vote_count) === 1 ? "" : "s"}`);
        card.append(heading);
        if (row.storage_path) {
          const { data: signed, error: mediaError } = await db().storage
            .from("buddy-challenge-submissions").createSignedUrl(row.storage_path, 900);
          if (!mediaError && signed?.signedUrl) {
            const extension = row.storage_path.split(".").pop().toLowerCase();
            const isVideo = ["mp4", "webm", "ogv", "mov", "m4v"].includes(extension);
            const media = document.createElement(isVideo ? "video" : "img");
            media.src = signed.signedUrl;
            if (isVideo) { media.controls = true; media.preload = "metadata"; }
            else { media.alt = `Challenge entry by ${names.get(row.submitter_id) || "Buddy member"}`; media.loading = "lazy"; }
            card.append(media);
          } else {
            card.append(make("p", "muted", "Evidence preview is temporarily unavailable."));
          }
        }
        card.append(caption, voteCount);
        const voteButton = make("button", row.my_vote ? "btn secondary" : "btn", row.my_vote ? "Your vote · Change vote" : "Vote for this entry");
        voteButton.type = "button";
        voteButton.disabled = !row.voting_open || row.submitter_id === user.id || Boolean(row.winner_submission_id);
        voteButton.addEventListener("click", async () => {
          voteButton.disabled = true;
          try {
            const { error: voteError } = await db().rpc("buddy_cast_challenge_vote", {
              p_submission_id: row.submission_id
            });
            if (voteError) throw voteError;
            setStatus(status, "Your vote has been recorded. You may change it until voting closes.", "success");
            await load();
          } catch (error) {
            setStatus(status, error.message || "Your vote could not be recorded.", "error");
            voteButton.disabled = false;
          }
        });
        const socialActions = make("div", "challenge-social-actions");
        const likeButton = make("button", myLikes.has(row.submission_id) ? "challenge-social-btn is-liked" : "challenge-social-btn");
        likeButton.type = "button";
        likeButton.setAttribute("aria-pressed", String(myLikes.has(row.submission_id)));
        const likeIcon = make("span", "challenge-social-icon", "♥");
        likeIcon.setAttribute("aria-hidden", "true");
        const likeLabel = make("span", "", myLikes.has(row.submission_id) ? "Liked" : "Like");
        const likeCount = make("span", "challenge-social-count", String(likesBySubmission.get(row.submission_id) || 0));
        likeButton.append(likeIcon, likeLabel, likeCount);
        likeButton.addEventListener("click", async () => {
          likeButton.disabled = true;
          try {
            if (myLikes.has(row.submission_id)) {
              const {error} = await db().from("challenge_submission_likes").delete()
                .eq("submission_id", row.submission_id).eq("user_id", user.id);
              if (error) throw error;
              myLikes.delete(row.submission_id);
              likeCount.textContent = String(Math.max(0, Number(likeCount.textContent) - 1));
              likeLabel.textContent = "Like";
              likeButton.classList.remove("is-liked");
              likeButton.setAttribute("aria-pressed", "false");
            } else {
              const {error} = await db().from("challenge_submission_likes").insert({submission_id: row.submission_id, user_id: user.id});
              if (error && error.code !== "23505") throw error;
              myLikes.add(row.submission_id);
              likeCount.textContent = String(Number(likeCount.textContent) + (error ? 0 : 1));
              likeLabel.textContent = "Liked";
              likeButton.classList.add("is-liked");
              likeButton.setAttribute("aria-pressed", "true");
            }
          } catch (error) {
            setStatus(status, error.message || "Could not update like.", "error");
          } finally { likeButton.disabled = false; }
        });

        const commentToggle = make("button", "challenge-social-btn", "");
        commentToggle.type = "button";
        const commentCount = (commentsBySubmission.get(row.submission_id) || []).length;
        commentToggle.append(make("span", "challenge-social-icon", "▢"), make("span", "", "Comment"), make("span", "challenge-social-count", String(commentCount)));
        const shareButton = make("button", "challenge-social-btn", "");
        shareButton.type = "button";
        shareButton.append(make("span", "challenge-social-icon", "↗"), make("span", "", "Share"));
        shareButton.addEventListener("click", async () => {
          const shareUrl = `${location.origin}/challenges/voting-gallery.html?id=${encodeURIComponent(row.challenge_id)}#submission-${encodeURIComponent(row.submission_id)}`;
          const shareData = {title: `${title.textContent} · Buddy challenge entry`, text: `View and vote for this Buddy challenge submission by ${names.get(row.submitter_id) || "a Buddy member"}.`, url: shareUrl};
          try {
            if (navigator.share) await navigator.share(shareData);
            else if (navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(shareUrl);
              setStatus(status, "Submission link copied. Share it with your friends!", "success");
            } else window.prompt("Copy this submission link:", shareUrl);
          } catch (error) {
            if (error.name !== "AbortError") setStatus(status, "Could not share this submission.", "error");
          }
        });
        socialActions.append(likeButton, commentToggle, shareButton);

        const commentPanel = make("section", "challenge-comment-panel");
        commentPanel.hidden = true;
        const commentList = make("div", "challenge-comment-list");
        const renderComment = comment => {
          const line = make("article", "challenge-comment");
          line.append(make("strong", "", names.get(comment.user_id) || "Buddy member"), make("p", "", comment.body), make("small", "muted", formatDate(comment.created_at)));
          commentList.append(line);
        };
        (commentsBySubmission.get(row.submission_id) || []).forEach(renderComment);
        if (!commentCount) commentList.append(make("p", "muted", "No comments yet. Be the first to comment."));
        const commentForm = make("form", "challenge-comment-form");
        const commentInput = make("textarea", "");
        commentInput.maxLength = 1000;
        commentInput.required = true;
        commentInput.rows = 2;
        commentInput.placeholder = "Write a comment…";
        const commentSubmit = make("button", "btn secondary", "Post comment");
        commentSubmit.type = "submit";
        commentForm.append(commentInput, commentSubmit);
        commentForm.addEventListener("submit", async event => {
          event.preventDefault();
          const body = commentInput.value.trim();
          if (!body) return;
          commentSubmit.disabled = true;
          try {
            const {data, error} = await db().from("challenge_submission_comments")
              .insert({submission_id: row.submission_id, user_id: user.id, body})
              .select("id,submission_id,user_id,body,created_at").single();
            if (error) throw error;
            const emptyMessage = commentList.querySelector(".muted");
            if (emptyMessage && !commentList.querySelector(".challenge-comment")) emptyMessage.remove();
            renderComment(data);
            commentToggle.querySelector(".challenge-social-count").textContent = String(Number(commentToggle.querySelector(".challenge-social-count").textContent) + 1);
            commentInput.value = "";
          } catch (error) {
            setStatus(status, error.message || "Could not post comment.", "error");
          } finally { commentSubmit.disabled = false; }
        });
        commentPanel.append(commentList, commentForm);
        commentToggle.addEventListener("click", () => {
          commentPanel.hidden = !commentPanel.hidden;
          if (!commentPanel.hidden) commentInput.focus();
        });
        card.append(socialActions, commentPanel, voteButton);
        list.append(card);
      }
      if (location.hash.startsWith("#submission-")) {
        const targetId = decodeURIComponent(location.hash.slice(1));
        window.setTimeout(() => document.getElementById(targetId)?.scrollIntoView({behavior: "smooth", block: "center"}), 150);
      }
      const leadingVotes = Math.max(0, ...rows.map(row => Number(row.vote_count) || 0));
      setStatus(status, allChallenges
        ? `${rows.length} public submission${rows.length === 1 ? "" : "s"} across all challenges. Voting availability and vote totals are managed separately for each challenge.`
        : open
          ? `Voting is open. Each verified member may cast one vote per challenge and may change it before closing. ${leadingVotes} / 100 votes for the current leader's qualification.`
          : winnerId ? "Voting is closed and the winner has been announced."
            : leadingVotes < 100 && Date.now() >= Date.parse(ends)
              ? "This challenge is inconclusive: no entry reached 100 valid votes after the one-time 48-hour extension. The Owner can refund the escrowed prize."
              : "Voting is closed. Only entries with at least 100 valid votes qualify for the prize.");

      // The database enforces owner-only finalization; this button is shown only to the owner role.
      const { data: roleData } = await db().rpc("buddy_my_admin_role");
      const votingClosed = Boolean(ends) && Date.now() >= Date.parse(ends);
      if (finalizeButton) finalizeButton.hidden = allChallenges || roleData !== "owner" || Boolean(winnerId) || !votingClosed || leadingVotes < 100;
      if (refundButton) refundButton.hidden = allChallenges || roleData !== "owner" || Boolean(winnerId) || !votingClosed || leadingVotes >= 100;
    };

    if (refundButton) refundButton.addEventListener("click", async () => {
      const reason = window.prompt("Confirm the reason for refunding this inconclusive challenge escrow (at least 8 characters):");
      if (!reason || reason.trim().length < 8) return;
      refundButton.disabled = true;
      try {
        const { error } = await db().rpc("buddy_owner_refund_challenge_escrow", {
          p_challenge_id: challengeId, p_reason: reason.trim()
        });
        if (error) throw error;
        setStatus(status, "The challenge is inconclusive and its escrowed Buddy Coins have been refunded to the creator.", "success");
        await load();
      } catch (error) {
        setStatus(status, error.message || "Could not refund the challenge escrow.", "error");
        refundButton.disabled = false;
      }
    });
    if (finalizeButton) finalizeButton.addEventListener("click", async () => {
      finalizeButton.disabled = true;
      try {
        const { data, error } = await db().rpc("buddy_owner_finalize_challenge_winner", {
          p_challenge_id: challengeId
        });
        if (error) throw error;
        setStatus(status, "Winner finalized and the advertised Buddy Coin reward credited to the winner's wallet.", "success");
        await load();
      } catch (error) {
        setStatus(status, error.message || "Could not finalize the winner.", "error");
        finalizeButton.disabled = false;
      }
    });
    await load();
  };

  const initAchievements = async () => {
    const user = await getUser();
    const status = document.querySelector("#achievementsStatus");
    const list = document.querySelector("#achievementsList");
    const { data: submissions, error } = await db()
      .from("challenge_submissions")
      .select("challenge_id,caption,created_at")
      .eq("user_id", user.id)
      .eq("review_status", "approved")
      .order("created_at", {ascending: false});
    if (error) throw error;
    if (!submissions || !submissions.length) {
      setStatus(status, "Approved challenge entries will appear here.");
      return;
    }
    const challenges = await getChallenges(Array.from(new Set(submissions.map(row => row.challenge_id))));
    const challengeById = new Map(challenges.map(challenge => [challenge.id, challenge]));
    submissions.forEach(submission => {
      const challenge = challengeById.get(submission.challenge_id);
      const item = make("article", "card");
      item.append(
        make("span", "pill", "Approved"),
        make("h3", "", challenge ? challenge.title : "Challenge completed"),
        challenge ? make("p", "notice", `${rewardLabel(challenge)} Payouts require review and are not automatically credited.`) : make("p", "notice", "Reward details are unavailable."),
        make("p", "", submission.caption || "Approved challenge entry"),
        make("p", "muted", `Approved entry submitted ${formatDate(submission.created_at)}.`)
      );
      list.append(item);
    });
    setStatus(status, `${submissions.length} approved challenge achievement${submissions.length === 1 ? "" : "s"}.`);
  };

  const initCreate = async () => {
    const user = await getUser();
    const form = document.querySelector("#createChallengeForm");
    const status = document.querySelector("#createChallengeStatus");
    const titleField = document.querySelector("#newChallengeTitle");
    const descriptionField = document.querySelector("#newChallengeDescription");
    const hashtagsField = document.querySelector("#challengeHashtags");
    const startsField = document.querySelector("#newChallengeStarts");
    const endsField = document.querySelector("#newChallengeEnds");
    const rewardField = document.querySelector("#proposedRewardCoins");
    const submitButton = form.querySelector('button[type="submit"]');

    form.addEventListener("submit", async event => {
      event.preventDefault();
      submitButton.disabled = true;
      setStatus(status, "Publishing your challenge…");
      try {
        const title = titleField.value.trim();
        const description = descriptionField.value.trim();
        if (!title || !description) throw new Error("Enter a title and challenge rules.");
        const rawTags = hashtagsField.value.match(/#[A-Za-z0-9_]+/g) || [];
        const hashtags = [...new Set(rawTags.map(tag => tag.toLowerCase()))];
        if (!hashtags.length) throw new Error("Add at least one hashtag, such as #BuddyChallenge.");
        const startsValue = startsField.value;
        const endsValue = endsField.value;
        const proposedRewardValue = rewardField.value.trim();
        if (!proposedRewardValue) throw new Error("Enter a suggested reward amount, or enter 0 if there is no reward.");
        const proposedRewardCoins = Number(proposedRewardValue);
        const startsAt = startsValue ? new Date(startsValue) : null;
        const endsAt = endsValue ? new Date(endsValue) : null;
        if (startsAt && Number.isNaN(startsAt.getTime())) throw new Error("Enter a valid start date.");
        if (endsAt && Number.isNaN(endsAt.getTime())) throw new Error("Enter a valid end date.");
        if (!endsAt) throw new Error("Set a challenge closing date. Community voting opens after submissions close and runs for seven days.");
        if (!Number.isSafeInteger(proposedRewardCoins) || proposedRewardCoins < 0) throw new Error("Enter 0 or a positive whole number of Buddy coins.");
        if (startsAt && endsAt && endsAt <= startsAt) throw new Error("The end date must be after the start date.");

        // The database RPC atomically checks the available balance, creates the
        // challenge, and reserves its advertised prize pool in escrow.
        const { data: challengeId, error: challengeError } = await db().rpc("buddy_create_funded_challenge", {
          p_title: title,
          p_description: `${description}\n\n${hashtags.join(" ")}`,
          p_starts_at: startsAt ? startsAt.toISOString() : null,
          p_ends_at: endsAt.toISOString(),
          p_reward_coins: proposedRewardCoins
        });
        if (challengeError) throw challengeError;
        const challenge = { id: challengeId };

        const postContent = `🏆 CHALLENGE: ${title}\n\n${description}\n\n${hashtags.join(" ")}\n\nJoin the challenge: /challenges/challenge-details.html?id=${encodeURIComponent(challenge.id)}`;
        const { error: postError } = await db().from("posts").insert({
          user_id: user.id,
          content: postContent,
          media_url: null,
          media_type: null
        });
        if (postError) {
          setStatus(status, `Challenge created, but its homepage post could not be published: ${postError.message}. Please contact support rather than creating it again.`, "error");
          return;
        }
        form.reset();
        setStatus(status, `Challenge published and ${proposedRewardCoins.toLocaleString()} BC secured in its reward escrow.`, "success");
        window.location.replace(new URL("../index.html", window.location.href).href);
      } catch (error) {
        setStatus(status, error.message || "Could not publish your challenge.", "error");
      } finally {
        submitButton.disabled = false;
      }
    });
  };

  const toLocalDateTime = value => {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };

  const page = document.querySelector("[data-challenge-page]")?.dataset.challengePage;
  if (!page) return;
  const initializers = {
    mine: initMine,
    details: () => initChallengePage("details"),
    participate: () => initChallengePage("participate"),
    submit: initSubmit,
    leaderboard: initLeaderboard,
    voting: initVotingGallery,
    achievements: initAchievements,
    create: initCreate
  };
  const init = initializers[page];
  if (init) init().catch(error => {
    const status = document.querySelector("[role='status']");
    if (status) setStatus(status, error.message || "Could not load challenges.", "error");
  });
})();
