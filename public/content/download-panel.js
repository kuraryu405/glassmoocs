(function () {
  function createDownloadPanelComponent(deps) {
    const {
      AGENT_LOG_HYPOTHESES,
      DOWNLOAD_STATUS,
      beginCollectionScope,
      buildCurrentPageDownloadPayload,
      clearStaleCollectingState,
      createCollectionCanceledError,
      createDebugLogContext,
      collectCourseAssetsFromCurrentPage,
      collectLectureAssetsFromCurrentPage,
      endCollectionScope,
      formatDownloadStateText,
      getDownloadProgress,
      getCurrentPageContext,
      getDownloadState,
      getSlidesCapturePermissionState,
      isCollectionScopeActive,
      normalizeText,
      openSlidesCapturePermissionWindow,
      pageNeedsSlidesCapturePermission,
      postAgentLog,
      requestBackgroundDownload,
      resetDownloadState,
    } = deps;

    let downloadRefreshTimer = 0;
    let debugClickProbeInstalled = false;
    let refreshSeq = 0;
    const panelRunState = new WeakMap();

    function getPanelRunEntry(panel) {
      let entry = panelRunState.get(panel);
      if (!entry) {
        entry = { runId: 0, graceTimer: 0 };
        panelRunState.set(panel, entry);
      }
      return entry;
    }

    function advancePanelRun(panel) {
      const entry = getPanelRunEntry(panel);
      if (entry.graceTimer) {
        window.clearTimeout(entry.graceTimer);
        entry.graceTimer = 0;
      }
      entry.runId += 1;
      return entry.runId;
    }

    function getPanelRunId(panel) {
      return getPanelRunEntry(panel).runId;
    }

    function getElementSummary(node) {
      if (!(node instanceof Element)) {
        return {
          nodeType: node?.nodeType || 0,
          tagName: '',
          id: '',
          className: '',
          action: '',
          disabled: false,
        };
      }

      return {
        nodeType: node.nodeType,
        tagName: normalizeText(node.tagName).toLowerCase(),
        id: normalizeText(node.id),
        className: normalizeText(
          typeof node.className === 'string' ? node.className : '',
        ),
        action: normalizeText(
          node.getAttribute('data-glassmoocs-download-action'),
        ),
        disabled: node instanceof HTMLButtonElement ? node.disabled : false,
      };
    }

    function getPanelDebugSnapshot(panel = null) {
      const panels = [
        ...document.querySelectorAll('.glassmoocs-download-panel'),
      ];
      const targetPanel = panel || panels[0] || null;
      const buttons = targetPanel
        ? [
            ...targetPanel.querySelectorAll(
              '[data-glassmoocs-download-action]',
            ),
          ].map((button) => getElementSummary(button))
        : [];

      return {
        href: window.location.href,
        panelCount: panels.length,
        targetPanelConnected: !!targetPanel?.isConnected,
        targetPanelBusy: normalizeText(
          targetPanel?.dataset?.glassmoocsDownloadBusy,
        ),
        buttons,
      };
    }

    function debugPanelLog(message, data = {}) {
      if (!__GLASSMOOCS_ENABLE_DEBUG_LOGS__) {
        return;
      }

      const payload =
        data && typeof data === 'object' && !Array.isArray(data) ? data : {};
      const logData = {
        ...payload,
        debugLogContext:
          payload.debugLogContext || createDebugLogContext('page-panel-click'),
      };
      postAgentLog(
        'content/download-panel.js',
        message,
        logData,
        AGENT_LOG_HYPOTHESES.page || AGENT_LOG_HYPOTHESES.queue || '',
      );
      console.debug('[glassmoocs:download-panel]', message, logData);
    }

    function installDebugClickProbe() {
      if (!__GLASSMOOCS_ENABLE_DEBUG_LOGS__ || debugClickProbeInstalled) {
        return;
      }

      debugClickProbeInstalled = true;
      document.addEventListener(
        'click',
        (event) => {
          const path = event.composedPath();
          const panel = path.find(
            (node) =>
              node instanceof HTMLElement &&
              node.classList.contains('glassmoocs-download-panel'),
          );
          const actionNode = path.find(
            (node) =>
              node instanceof HTMLElement &&
              node.hasAttribute('data-glassmoocs-download-action'),
          );
          const elementAtPoint =
            Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
              ? document.elementFromPoint(event.clientX, event.clientY)
              : null;
          const pointPanel = elementAtPoint?.closest?.(
            '.glassmoocs-download-panel',
          );

          if (!panel && !pointPanel && !actionNode) {
            return;
          }

          debugPanelLog('document click probe observed download panel click', {
            clientX: event.clientX,
            clientY: event.clientY,
            eventPhase: event.eventPhase,
            defaultPrevented: event.defaultPrevented,
            cancelBubble: event.cancelBubble,
            target: getElementSummary(event.target),
            actionNode: getElementSummary(actionNode),
            elementAtPoint: getElementSummary(elementAtPoint),
            snapshot: getPanelDebugSnapshot(panel || pointPanel),
          });
        },
        true,
      );
    }

    function getDownloadPanelAnchor() {
      const pageNavigation = document.querySelector(
        'nav[aria-label="page navigation"]',
      );
      if (pageNavigation?.querySelector('.pagination')) {
        return {
          node: pageNavigation,
          placement: 'beforebegin',
        };
      }

      const contentHeader = document.querySelector('.content-header');
      if (contentHeader) {
        return {
          node: contentHeader,
          placement: 'afterend',
        };
      }

      const contentWrapper = document.querySelector('.content-wrapper');
      if (contentWrapper) {
        return {
          node: contentWrapper,
          placement: 'prepend',
        };
      }

      return {
        node: document.body,
        placement: 'prepend',
      };
    }

    function setPanelNodeText(node, text) {
      if (node instanceof HTMLElement && node.textContent !== text) {
        node.textContent = text;
      }
    }

    function mountDownloadPanel(panel, anchorTarget) {
      const anchor = anchorTarget?.node;
      const placement = anchorTarget?.placement || 'prepend';

      debugPanelLog('mounting download panel', {
        placement,
        anchor: getElementSummary(anchor),
        before: getPanelDebugSnapshot(panel),
      });

      if (!anchor || (placement !== 'prepend' && !anchor.parentElement)) {
        insertDownloadPanelOrdered(document.body, panel);
        debugPanelLog('download panel mounted on body', {
          after: getPanelDebugSnapshot(panel),
        });
        return;
      }

      if (placement === 'beforebegin') {
        if (anchor.previousElementSibling !== panel) {
          anchor.insertAdjacentElement('beforebegin', panel);
        }
        debugPanelLog('download panel mounted before anchor', {
          after: getPanelDebugSnapshot(panel),
        });
        return;
      }

      if (placement === 'afterend') {
        if (anchor.nextElementSibling !== panel) {
          anchor.insertAdjacentElement('afterend', panel);
        }
        debugPanelLog('download panel mounted after anchor', {
          after: getPanelDebugSnapshot(panel),
        });
        return;
      }

      insertDownloadPanelOrdered(anchor, panel);
      debugPanelLog('download panel mounted inside anchor', {
        after: getPanelDebugSnapshot(panel),
      });
    }

    function insertDownloadPanelOrdered(container, panel) {
      if (!(container instanceof Element)) return;
      if (container.firstElementChild !== panel) {
        container.prepend(panel);
      }
    }

    async function refreshDownloadPanels() {
      const panels = [
        ...document.querySelectorAll('.glassmoocs-download-panel'),
      ];
      if (!panels.length) return;

      const seq = ++refreshSeq;
      const pageContext = getCurrentPageContext(document, window.location.href);
      const state = await getDownloadState();
      if (seq !== refreshSeq) return;

      let slidesCapturePermissionGranted = false;
      try {
        slidesCapturePermissionGranted =
          await getSlidesCapturePermissionState();
      } catch {
        slidesCapturePermissionGranted = false;
      }
      if (seq !== refreshSeq) return;
      const busy =
        state.status === DOWNLOAD_STATUS.collecting ||
        state.status === DOWNLOAD_STATUS.downloading ||
        state.status === DOWNLOAD_STATUS.rendering ||
        state.status === DOWNLOAD_STATUS.printing;

      debugPanelLog('refreshing download panels', {
        stateStatus: normalizeText(state.status),
        busy,
        pageContext: {
          courseUrl: normalizeText(pageContext?.courseUrl),
          lectureUrl: normalizeText(pageContext?.lectureUrl),
          assetCount: Array.isArray(pageContext?.assetCandidates)
            ? pageContext.assetCandidates.length
            : -1,
          pageTitle: normalizeText(pageContext?.pageTitle),
        },
        panelCount: panels.length,
      });

      panels.forEach((panel) => {
        const badgeNode = panel.querySelector('.glassmoocs-download-badge');
        const contextNode = panel.querySelector('.glassmoocs-download-context');
        const detailsNode = panel.querySelector('.glassmoocs-download-details');
        const progressNode = panel.querySelector(
          '.glassmoocs-download-progress',
        );
        const progressBarNode = panel.querySelector(
          '.glassmoocs-download-progress-bar',
        );
        const progressLabelNode = panel.querySelector(
          '.glassmoocs-download-progress-label',
        );
        const statusNode = panel.querySelector('.glassmoocs-download-status');
        const resetButton = panel.querySelector(
          '[data-glassmoocs-download-action="reset"]',
        );
        const collectButton = panel.querySelector(
          '[data-glassmoocs-download-action="course"]',
        );
        const lectureButton = panel.querySelector(
          '[data-glassmoocs-download-action="lecture"]',
        );
        const pageButton = panel.querySelector(
          '[data-glassmoocs-download-action="page"]',
        );
        const permissionSection = panel.querySelector(
          '.glassmoocs-download-permission',
        );
        const permissionStatusNode = panel.querySelector(
          '.glassmoocs-download-permission-status',
        );
        const permissionButton = panel.querySelector(
          '[data-glassmoocs-download-action="grant-slides-capture"]',
        );

        const assetCount = Array.isArray(pageContext?.assetCandidates)
          ? pageContext.assetCandidates.length
          : 0;
        const isIdle = !state || state.status === DOWNLOAD_STATUS.idle;
        const stateSig = getBackgroundStateSignature(state);

        // 別の操作や popup 側でバックグラウンド状態が変わった場合は、
        // 古い一時エラーフラグを引きずらない。
        if (
          panel.dataset.glassmoocsPanelError === 'true' &&
          panel.dataset.glassmoocsErrorStateSig !== stateSig
        ) {
          delete panel.dataset.glassmoocsPanelError;
          delete panel.dataset.glassmoocsErrorStateSig;
        }

        // バックグラウンド側が実行状態に入ったらローカルの起動中フラグを解除する。
        if (busy && panel.dataset.glassmoocsDownloadBusy === 'true') {
          panel.dataset.glassmoocsDownloadBusy = 'false';
        }

        const localBusy = panel.dataset.glassmoocsDownloadBusy === 'true';
        const effectiveBusy = busy || localBusy;
        const hasTransientError = panel.dataset.glassmoocsPanelError === 'true';

        if (badgeNode instanceof HTMLElement) {
          setPanelNodeText(
            badgeNode,
            assetCount > 0 ? `資料 ${assetCount}件` : 'このページ資料なし',
          );
          badgeNode.dataset.hasAssets = assetCount > 0 ? 'true' : 'false';
        }

        const contextLabel = normalizeText(
          pageContext?.pageTitle ||
            pageContext?.lectureName ||
            pageContext?.courseName,
          '講義ページ',
        );
        if (contextNode) {
          setPanelNodeText(contextNode, contextLabel);
          contextNode.setAttribute(
            'title',
            [
              pageContext?.courseName,
              pageContext?.lectureGroup,
              pageContext?.lectureName,
              pageContext?.pageTitle,
            ]
              .filter(Boolean)
              .join(' / '),
          );
        }

        if (statusNode && !localBusy && !hasTransientError) {
          setPanelNodeText(
            statusNode,
            formatDownloadStateText(state, pageContext),
          );
        }

        const progress = getDownloadProgress(state);
        if (progressNode instanceof HTMLElement) {
          progressNode.hidden = localBusy || !progress;
        }
        if (progressBarNode instanceof HTMLElement) {
          progressBarNode.style.width = progress
            ? `${progress.percent}%`
            : '0%';
        }
        if (progressLabelNode instanceof HTMLElement) {
          setPanelNodeText(
            progressLabelNode,
            progress
              ? `進捗 ${progress.percent}%${progress.label ? ` · ${progress.label}` : ''}`
              : '',
          );
        }

        const needsPermission = pageNeedsSlidesCapturePermission(
          state,
          slidesCapturePermissionGranted,
        );

        if (permissionSection instanceof HTMLElement) {
          permissionSection.hidden = !needsPermission;
        }

        if (permissionStatusNode instanceof HTMLElement) {
          setPanelNodeText(
            permissionStatusNode,
            slidesCapturePermissionGranted
              ? 'キャプチャ権限は付与済みです。'
              : needsPermission
                ? '高速エクスポートが失敗したため、フォールバック用のキャプチャ権限を許可してください。'
                : '',
          );
        }

        if (detailsNode instanceof HTMLElement) {
          detailsNode.hidden =
            isIdle && !localBusy && !needsPermission && !hasTransientError;
        }

        syncPanelButtons(panel, {
          pageContext,
          effectiveBusy,
          slidesCapturePermissionGranted,
          isIdle,
          localBusy,
          hasTransientError,
          collectButton,
          lectureButton,
          pageButton,
          permissionButton,
          resetButton,
        });

        debugPanelLog('download panel refreshed', {
          snapshot: getPanelDebugSnapshot(panel),
          stateStatus: normalizeText(state.status),
          busy: effectiveBusy,
        });
      });
    }

    function getBackgroundStateSignature(state) {
      if (!state || typeof state !== 'object') return 'idle|||';
      return [
        normalizeText(state.status, DOWNLOAD_STATUS.idle),
        normalizeText(state.startedAt),
        normalizeText(state.finishedAt),
        normalizeText(state.lastError),
      ].join('|');
    }

    function syncPanelButtons(panel, options) {
      const {
        pageContext,
        effectiveBusy,
        slidesCapturePermissionGranted = false,
        isIdle = true,
        localBusy = false,
        hasTransientError = false,
        collectButton = panel.querySelector(
          '[data-glassmoocs-download-action="course"]',
        ),
        lectureButton = panel.querySelector(
          '[data-glassmoocs-download-action="lecture"]',
        ),
        pageButton = panel.querySelector(
          '[data-glassmoocs-download-action="page"]',
        ),
        permissionButton = panel.querySelector(
          '[data-glassmoocs-download-action="grant-slides-capture"]',
        ),
        resetButton = panel.querySelector(
          '[data-glassmoocs-download-action="reset"]',
        ),
      } = options;

      const assetCount = Array.isArray(pageContext?.assetCandidates)
        ? pageContext.assetCandidates.length
        : 0;
      const hasLecture = Boolean(pageContext?.lectureUrl);
      const hasCourse = Boolean(pageContext?.courseUrl);

      if (resetButton instanceof HTMLButtonElement) {
        resetButton.hidden = isIdle && !localBusy && !hasTransientError;
        setPanelNodeText(resetButton, effectiveBusy ? '中断' : 'クリア');
      }

      if (permissionButton instanceof HTMLButtonElement) {
        permissionButton.disabled =
          effectiveBusy || slidesCapturePermissionGranted;
      }

      if (collectButton instanceof HTMLButtonElement) {
        collectButton.disabled = effectiveBusy || !hasCourse;
      }

      if (lectureButton instanceof HTMLButtonElement) {
        lectureButton.disabled = effectiveBusy || !hasLecture;
        lectureButton.title = hasLecture
          ? 'この回の全ページの資料をまとめて保存します'
          : '講義ページを開いているときに利用できます';
      }

      if (pageButton instanceof HTMLButtonElement) {
        pageButton.disabled = effectiveBusy || assetCount === 0;
        pageButton.classList.toggle('primary', assetCount > 0);
        pageButton.title =
          assetCount > 0
            ? `このページの資料 ${assetCount} 件を保存します`
            : 'このページに保存対象の資料はありません';
      }
    }

    function scheduleDownloadPanelRefresh() {
      if (downloadRefreshTimer) {
        debugPanelLog('download panel refresh already scheduled');
        return;
      }

      debugPanelLog('scheduling download panel refresh');

      downloadRefreshTimer = window.setTimeout(() => {
        downloadRefreshTimer = 0;
        refreshDownloadPanels();
      }, 60);
    }

    async function runWithCollectionGuard(task) {
      const hasGuard =
        typeof beginCollectionScope === 'function' &&
        typeof isCollectionScopeActive === 'function' &&
        typeof endCollectionScope === 'function';
      const token = hasGuard ? beginCollectionScope() : 0;

      try {
        const result = await task(token, () => {
          if (hasGuard && !isCollectionScopeActive(token)) {
            throw typeof createCollectionCanceledError === 'function'
              ? createCollectionCanceledError()
              : Object.assign(new Error('資料収集を中断しました。'), {
                  code: 'canceled',
                });
          }
        });
        return result;
      } catch (error) {
        if (
          error?.code !== 'canceled' &&
          typeof clearStaleCollectingState === 'function' &&
          (!hasGuard || isCollectionScopeActive(token))
        ) {
          await clearStaleCollectingState(token).catch(() => {});
        }
        throw error;
      } finally {
        if (hasGuard) {
          endCollectionScope(token);
        }
      }
    }

    async function handleCourseCollectionRequest() {
      return runWithCollectionGuard(async (token, assertActive) => {
        const debugLogContext = createDebugLogContext('course-collection');
        debugPanelLog('course collection action start', { debugLogContext });
        const result = await collectCourseAssetsFromCurrentPage(token);
        assertActive();
        debugPanelLog('course collection assets collected', {
          debugLogContext,
          courseName: normalizeText(result.courseName),
          assetCount: Array.isArray(result.assets) ? result.assets.length : -1,
        });
        await requestBackgroundDownload(
          {
            courseName: result.courseName,
            assets: result.assets,
          },
          debugLogContext,
        );
        return result;
      });
    }

    async function handleCurrentPageDownloadRequest() {
      return runWithCollectionGuard(async (token, assertActive) => {
        const pageContext = getCurrentPageContext(
          document,
          window.location.href,
        );
        const debugLogContext = createDebugLogContext('current-page-download');
        postAgentLog(
          'content.js:handleCurrentPageDownloadRequest',
          'starting current-page download request',
          {
            debugLogContext,
            href: window.location.href,
            assetCount: pageContext?.assetCandidates?.length || 0,
            pageTitle: pageContext?.pageTitle || '',
          },
          AGENT_LOG_HYPOTHESES.queue,
        );

        const payload = await buildCurrentPageDownloadPayload(token);
        assertActive();
        if (!payload.assets.length) {
          postAgentLog(
            'content.js:handleCurrentPageDownloadRequest',
            'current-page download found no assets',
            {
              debugLogContext,
              href: window.location.href,
              pageTitle: pageContext?.pageTitle || '',
            },
            AGENT_LOG_HYPOTHESES.page,
          );
          throw new Error(
            'このページでダウンロード可能な資料が見つかりませんでした。',
          );
        }

        await requestBackgroundDownload(payload, debugLogContext);
        postAgentLog(
          'content.js:handleCurrentPageDownloadRequest',
          'current-page download request queued',
          {
            debugLogContext,
            href: window.location.href,
            assetCount: payload.assets.length,
            kinds: payload.assets.map((asset) => asset.kind),
          },
          AGENT_LOG_HYPOTHESES.queue,
        );
        return payload;
      });
    }

    async function handleLectureDownloadRequest() {
      return runWithCollectionGuard(async (token, assertActive) => {
        const debugLogContext = createDebugLogContext('lecture-download');
        debugPanelLog('lecture download action start', { debugLogContext });
        const payload = await collectLectureAssetsFromCurrentPage(token);
        assertActive();
        debugPanelLog('lecture download assets collected', {
          debugLogContext,
          courseName: normalizeText(payload.courseName),
          assetCount: Array.isArray(payload.assets)
            ? payload.assets.length
            : -1,
        });
        await requestBackgroundDownload(
          {
            courseName: payload.courseName,
            assets: payload.assets,
          },
          debugLogContext,
        );
        return payload;
      });
    }

    function toPanelActionErrorMessage(error) {
      const message = normalizeText(error?.message);
      // 拡張機能の再読み込み/更新後にページを再読み込みしていないと
      // content script が孤児化し、DOM 抽出は動くが background 通信だけが
      // 死ぬ (候補数は出るのにボタンが効かない、の正体)。
      if (/context invalidated/i.test(message)) {
        return '拡張機能の更新後はページの再読み込みが必要です。このページを再読み込みしてからもう一度押してください。';
      }
      return message || '資料処理に失敗しました。';
    }

    async function runPanelAction(panel, action) {
      if (panel.dataset.glassmoocsDownloadBusy === 'true') {
        return;
      }

      const runId = advancePanelRun(panel);
      const statusNode = panel.querySelector('.glassmoocs-download-status');
      const detailsNode = panel.querySelector('.glassmoocs-download-details');
      const progressNode = panel.querySelector('.glassmoocs-download-progress');
      const pageContext = getCurrentPageContext(document, window.location.href);

      debugPanelLog('panel action run requested', {
        snapshot: getPanelDebugSnapshot(panel),
      });
      delete panel.dataset.glassmoocsPanelError;
      delete panel.dataset.glassmoocsErrorStateSig;
      panel.dataset.glassmoocsDownloadBusy = 'true';
      syncPanelButtons(panel, {
        pageContext,
        effectiveBusy: true,
        isIdle: true,
        localBusy: true,
        hasTransientError: false,
      });
      if (progressNode instanceof HTMLElement) {
        progressNode.hidden = true;
      }
      if (detailsNode instanceof HTMLElement) {
        detailsNode.hidden = false;
      }
      if (statusNode) {
        statusNode.textContent = '資料保存を開始しています...';
      }

      let succeeded = false;
      try {
        await action();
        if (runId !== getPanelRunId(panel)) return;
        succeeded = true;
        debugPanelLog('panel action completed', {
          snapshot: getPanelDebugSnapshot(panel),
        });
      } catch (error) {
        if (runId !== getPanelRunId(panel)) return;
        if (error?.code === 'canceled') {
          debugPanelLog('panel action canceled', {
            snapshot: getPanelDebugSnapshot(panel),
          });
          panel.dataset.glassmoocsDownloadBusy = 'false';
          await refreshDownloadPanels();
          return;
        }

        debugPanelLog('panel action failed', {
          error: {
            name: normalizeText(error?.name),
            message: normalizeText(error?.message),
            stack: normalizeText(
              typeof error?.stack === 'string'
                ? error.stack.split('\n')[0]
                : '',
            ),
          },
          snapshot: getPanelDebugSnapshot(panel),
        });
        const currentState = await getDownloadState();
        if (runId !== getPanelRunId(panel)) return;
        panel.dataset.glassmoocsPanelError = 'true';
        panel.dataset.glassmoocsErrorStateSig =
          getBackgroundStateSignature(currentState);
        panel.dataset.glassmoocsDownloadBusy = 'false';
        if (detailsNode instanceof HTMLElement) {
          detailsNode.hidden = false;
        }
        if (statusNode) {
          statusNode.textContent = toPanelActionErrorMessage(error);
        }
        await refreshDownloadPanels();
        return;
      }

      if (succeeded && runId === getPanelRunId(panel)) {
        // background の queueDownloads() が非同期で state を書くまで
        // 一瞬 idle に戻ってボタンが再有効化されないよう猶予を置く。
        const runEntry = getPanelRunEntry(panel);
        runEntry.graceTimer = window.setTimeout(() => {
          runEntry.graceTimer = 0;
          if (runId !== getPanelRunId(panel)) return;
          if (panel.dataset.glassmoocsDownloadBusy === 'true') {
            panel.dataset.glassmoocsDownloadBusy = 'false';
          }
          refreshDownloadPanels();
        }, 180);
        scheduleDownloadPanelRefresh();
      }
    }

    function createActionButton(label, action, className = '') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className
        ? `glassmoocs-download-button ${className}`
        : 'glassmoocs-download-button';
      button.dataset.glassmoocsDownloadAction = action;
      button.textContent = label;
      return button;
    }

    function createDownloadPanel() {
      installDebugClickProbe();
      const panel = document.createElement('section');
      panel.className = 'glassmoocs-download-panel';
      panel.dataset.glassmoocsDownloadPanel = 'true';

      const bar = document.createElement('div');
      bar.className = 'glassmoocs-download-bar';

      const meta = document.createElement('div');
      meta.className = 'glassmoocs-download-meta';

      const badge = document.createElement('span');
      badge.className = 'glassmoocs-download-badge';
      badge.textContent = '資料を確認中';

      const contextNode = document.createElement('span');
      contextNode.className = 'glassmoocs-download-context';

      meta.append(badge, contextNode);

      const actions = document.createElement('div');
      actions.className = 'glassmoocs-download-actions';
      actions.append(
        createActionButton('このページを保存', 'page', 'primary'),
        createActionButton('この回を保存', 'lecture'),
        createActionButton('この科目を収集', 'course'),
      );

      bar.append(meta, actions);

      const details = document.createElement('div');
      details.className = 'glassmoocs-download-details';
      details.hidden = true;

      const permissionSection = document.createElement('div');
      permissionSection.className = 'glassmoocs-download-permission';
      permissionSection.hidden = true;

      const permissionTitle = document.createElement('p');
      permissionTitle.className = 'glassmoocs-download-permission-title';
      permissionTitle.textContent = 'Slides キャプチャ';

      const permissionBody = document.createElement('p');
      permissionBody.className = 'glassmoocs-download-permission-body';
      permissionBody.textContent =
        '通常は不要ですが、高速エクスポートが失敗した場合は表示タブキャプチャのフォールバックを使います。';

      const permissionActions = document.createElement('div');
      permissionActions.className = 'glassmoocs-download-permission-actions';
      const permissionButton = createActionButton(
        '権限を許可する',
        'grant-slides-capture',
      );
      permissionActions.append(permissionButton);

      const permissionStatusNode = document.createElement('p');
      permissionStatusNode.className = 'glassmoocs-download-permission-status';

      permissionSection.append(
        permissionTitle,
        permissionBody,
        permissionActions,
        permissionStatusNode,
      );

      const progress = document.createElement('div');
      progress.className = 'glassmoocs-download-progress';
      progress.hidden = true;

      const progressTrack = document.createElement('div');
      progressTrack.className = 'glassmoocs-download-progress-track';
      const progressBar = document.createElement('div');
      progressBar.className = 'glassmoocs-download-progress-bar';
      progressTrack.append(progressBar);

      const progressLabel = document.createElement('p');
      progressLabel.className = 'glassmoocs-download-progress-label';
      progress.append(progressTrack, progressLabel);

      const statusRow = document.createElement('div');
      statusRow.className = 'glassmoocs-download-status-row';

      const statusNode = document.createElement('p');
      statusNode.className = 'glassmoocs-download-status';

      const resetButton = createActionButton('クリア', 'reset', 'subtle');
      resetButton.hidden = true;

      statusRow.append(statusNode, resetButton);
      details.append(permissionSection, progress, statusRow);
      panel.append(bar, details);

      panel.addEventListener(
        'click',
        (event) => {
          debugPanelLog('panel click listener entered', {
            target: getElementSummary(event.target),
            currentTarget: getElementSummary(event.currentTarget),
            defaultPrevented: event.defaultPrevented,
            snapshot: getPanelDebugSnapshot(panel),
          });
          const button = event
            .composedPath()
            .find(
              (node) =>
                node instanceof HTMLButtonElement &&
                node.matches('[data-glassmoocs-download-action]'),
            );
          if (!(button instanceof HTMLButtonElement)) {
            debugPanelLog('panel click ignored: no action button in path', {
              snapshot: getPanelDebugSnapshot(panel),
            });
            return;
          }
          if (!panel.contains(button)) {
            debugPanelLog('panel click ignored: button outside panel', {
              button: getElementSummary(button),
              snapshot: getPanelDebugSnapshot(panel),
            });
            return;
          }
          if (button.disabled) {
            debugPanelLog('panel click ignored: button disabled', {
              button: getElementSummary(button),
              snapshot: getPanelDebugSnapshot(panel),
            });
            return;
          }

          const action = button.dataset.glassmoocsDownloadAction;
          if (action === 'reset') {
            event.preventDefault();
            event.stopPropagation();
            advancePanelRun(panel);
            panel.dataset.glassmoocsDownloadBusy = 'false';
            delete panel.dataset.glassmoocsPanelError;
            delete panel.dataset.glassmoocsErrorStateSig;
            if (typeof resetDownloadState === 'function') {
              resetDownloadState()
                .catch(() => {})
                .finally(() => {
                  refreshDownloadPanels();
                });
            } else {
              refreshDownloadPanels();
            }
            return;
          }

          if (
            action !== 'course' &&
            action !== 'lecture' &&
            action !== 'page'
          ) {
            debugPanelLog('panel click ignored: unsupported action', {
              action: normalizeText(action),
              button: getElementSummary(button),
            });
            return;
          }

          if (panel.dataset.glassmoocsDownloadBusy === 'true') {
            debugPanelLog('panel click ignored: panel busy', {
              action: normalizeText(action),
              snapshot: getPanelDebugSnapshot(panel),
            });
            return;
          }

          event.preventDefault();
          event.stopPropagation();
          debugPanelLog('panel click dispatching action', {
            action: normalizeText(action),
            button: getElementSummary(button),
            snapshot: getPanelDebugSnapshot(panel),
          });

          const handler =
            action === 'course'
              ? handleCourseCollectionRequest
              : action === 'lecture'
                ? handleLectureDownloadRequest
                : handleCurrentPageDownloadRequest;
          runPanelAction(panel, handler);
        },
        true,
      );

      permissionButton.addEventListener('click', async (event) => {
        debugPanelLog('permission button click listener entered', {
          snapshot: getPanelDebugSnapshot(panel),
        });
        event.preventDefault();
        event.stopPropagation();
        permissionButton.disabled = true;
        permissionStatusNode.textContent =
          '拡張機能の popup を開いて、Slides キャプチャ権限を許可してください。';

        try {
          await openSlidesCapturePermissionWindow();
          permissionStatusNode.textContent =
            '許可ウィンドウを開きました。Chromium で反応しない場合は、ツールバーの拡張機能 popup から許可してください。';
        } catch (error) {
          permissionStatusNode.textContent = normalizeText(
            error?.message,
            '許可ウィンドウを開けませんでした。',
          );
        } finally {
          permissionButton.disabled = false;
        }
      });

      return panel;
    }

    function buildContextSignature(pageContext) {
      if (!pageContext) return '';
      const assets = Array.isArray(pageContext.assetCandidates)
        ? pageContext.assetCandidates
        : [];
      return [
        normalizeText(pageContext.courseUrl),
        normalizeText(pageContext.lectureUrl),
        normalizeText(pageContext.pageUrl),
        normalizeText(pageContext.courseName),
        normalizeText(pageContext.lectureGroup),
        normalizeText(pageContext.lectureName),
        normalizeText(pageContext.pageTitle),
        assets.map((item) => normalizeText(item?.url)).join('|'),
      ].join('::');
    }

    function injectDownloadControls(precomputedPageContext = null) {
      const pageContext =
        precomputedPageContext ||
        getCurrentPageContext(document, window.location.href);
      let panel = document.querySelector('.glassmoocs-download-panel');
      const isNewPanel = !panel;

      debugPanelLog('injectDownloadControls called', {
        hasPageContext: !!pageContext,
        existingPanel: !!panel,
        pageContext: {
          courseUrl: normalizeText(pageContext?.courseUrl),
          lectureUrl: normalizeText(pageContext?.lectureUrl),
          assetCount: Array.isArray(pageContext?.assetCandidates)
            ? pageContext.assetCandidates.length
            : -1,
          pageTitle: normalizeText(pageContext?.pageTitle),
        },
      });

      if (!pageContext) {
        postAgentLog(
          'content.js:injectDownloadControls',
          'page context unavailable; removing panel if present',
          {
            href: window.location.href,
          },
          AGENT_LOG_HYPOTHESES.page,
        );
        panel?.remove();
        return;
      }

      if (!panel) {
        panel = createDownloadPanel();
      }

      const anchor = getDownloadPanelAnchor();
      mountDownloadPanel(panel, anchor);

      const nextSignature = buildContextSignature(pageContext);
      if (isNewPanel || panel.dataset.glassmoocsContextSig !== nextSignature) {
        panel.dataset.glassmoocsContextSig = nextSignature;
        scheduleDownloadPanelRefresh();
      }
    }

    return {
      handleCourseCollectionRequest,
      handleLectureDownloadRequest,
      handleCurrentPageDownloadRequest,
      injectDownloadControls,
      scheduleDownloadPanelRefresh,
    };
  }

  globalThis.__glassmoocsCreateDownloadPanelComponent =
    createDownloadPanelComponent;
})();
