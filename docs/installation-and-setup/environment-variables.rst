
.. _Environment Variables:

Environment Variables
=========================

STIG Manager is configured via its Environment Variables

.. note::
  Environment variables starting with ``STIGMAN_DEV_`` should generally not be changed from their default values in a production environment.


.. csv-table:: STIG Manager Environment Variables
  :file: envvars.csv
  :widths: 20, 70, 10 
  :header-rows: 1
  :align: left
  :class: tight-table




.. csv-table:: Useful Node.js Environment Variables
  :file: envvars-node.csv
  :widths: 20, 70, 10
  :header-rows: 1
  :align: left
  :class: tight-table


The following variables apply only to the :ref:`Standalone <deploy-standalone>` launcher. In that mode the launcher manages the database and authentication itself, automatically providing ``STIGMAN_OIDC_PROVIDER``, the ``STIGMAN_DB_*`` connection variables, and defaults for ``STIGMAN_API_ADDRESS`` (``127.0.0.1``), ``STIGMAN_API_PORT`` (``42001``), ``STIGMAN_LOG_LEVEL`` (``2`` — warnings and errors only), and the ``STIGMAN_CLIENT_WELCOME_*`` variables. Any of the standard variables above may still be set to override those defaults.

.. csv-table:: STIG Manager Standalone Environment Variables
  :file: envvars-standalone.csv
  :widths: 20, 70, 10
  :header-rows: 1
  :align: left
  :class: tight-table
